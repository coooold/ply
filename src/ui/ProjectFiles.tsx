import {useLayoutEffect,useMemo,useRef,useState,type FormEvent,type KeyboardEvent} from 'react'
import {ChevronDown,ChevronRight,Eye,EyeOff,FileCode2,FileDiff,FileJson,FilePlus,FileText,FolderOpen,FolderPlus,LocateFixed,RefreshCw,SquarePen,Trash2} from 'lucide-react'
import {explorerPath,projectTree,visibleProjectTree,type ExplorerNode,type ExplorerProject} from '../domain/explorer.ts'
import {syncProjectEntry} from '../domain/sessionEditor.ts'
import {planDirectoryName} from '../domain/planFiles.ts'
import {label,type DocumentPath} from '../domain/workflow.ts'
import {createProjectEntry,deleteProjectEntry,renameProjectEntry,revealProjectEntry,type GitChange} from '../platform/projects'
import {useApp} from './context'
import {useSidebarMenu} from './SidebarMenu'
import {isMarkdown} from './MarkdownEditor'
import './project-files.css'

function fileIcon(name:string){
  if(/\.jsonc?$/i.test(name))return <FileJson className="amber"/>
  if(/\.(tsx?|jsx?|mjs|rs|go|php|css|html?|py|java|vue)$/i.test(name))return <FileCode2 className="blue"/>
  return <FileText/>
}

type Location = {project:ExplorerProject,path:string}
type EntryDraft = Location & {changesOnly:boolean,directory:boolean,key:number,branch?:string,rename?:string}
type BeginCreation = (location:Location,directory:boolean,rename?:string)=>void
type FinishCreation = (draft:EntryDraft,path?:string)=>void
type DeleteEntry = (project:ExplorerProject,path:string)=>void

const canReveal=typeof navigator!=='undefined'&&/^(Mac|Win)/.test(navigator.platform)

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

function EntryForm({draft,finish}:{draft:EntryDraft,finish:FinishCreation}){
  const original=draft.rename?.split('/').at(-1)
  const [value,setValue]=useState(original??'')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const writing=useRef(false)
  const field=useRef<HTMLInputElement>(null)
  const action=draft.rename?'重命名':creationLabel(draft.directory)
  const label=locationLabel(draft.rename?{...draft,path:draft.rename}:draft)
  useLayoutEffect(()=>{
    field.current?.scrollIntoView({block:'nearest'})
    field.current?.focus({preventScroll:true})
    if(draft.rename)field.current?.select()
  },[])
  async function submit(event:FormEvent){
    event.preventDefault()
    if(writing.current)return
    const relative=value.replaceAll('\\','/')
    const name=draft.directory?relative.replace(/\/$/,''):relative
    if(draft.rename){
      if(relative.includes('/')){setError('请输入新名称，不要包含路径。');return}
      if(name===original){finish(draft);return}
    }
    if(!name.trim()||name.split('/').some(segment=>!segment||segment==='.'||segment==='..')||/^[A-Za-z]:/.test(name)){
      setError(draft.rename?'请输入新名称。':'请输入当前目录下的名称或相对路径。')
      return
    }
    let path=draft.path?draft.path+'/'+name:name
    writing.current=true
    setBusy(true)
    setError('')
    try{
      if(draft.rename)path=await renameProjectEntry(draft.project.root!,draft.rename,name,draft.branch)
      else await createProjectEntry(draft.project.root!,path,draft.directory,draft.branch)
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
      {draft.rename?<SquarePen aria-hidden="true"/>:draft.directory?<FolderPlus aria-hidden="true"/>:<FilePlus aria-hidden="true"/>}
      <input ref={field} aria-label={draft.rename?'新名称':action+'名称'} aria-description={label} placeholder={draft.rename?'新名称':'名称或相对路径'}
        autoComplete="off" spellCheck={false} readOnly={busy} aria-invalid={!!error} value={value}
        onChange={event=>{setValue(event.target.value);setError('')}}
        onKeyDown={event=>{if(event.key==='Enter'&&event.nativeEvent.isComposing)event.preventDefault()}}/>
    </div>
    {error&&<div className="ide-create-error" role="alert">{error}</div>}
  </form>
}

function ProjectRoot({item,open,toggle,reveal,draft,begin,finish,remove,select,changesOnly=false,historical=false}:{
  historical?:boolean,changesOnly?:boolean,item:ExplorerProject,open:boolean,toggle:(open:boolean)=>void,reveal:number,draft?:EntryDraft,
  begin:BeginCreation,finish:FinishCreation,remove:DeleteEntry,select:(location:Location)=>void
}){
  const {w,refresh,documentPath,openDocument,notify}=useApp()
  const {menu,copy}=useSidebarMenu()
  const {name,root,project,children}=item
  const [toggled,setToggled]=useState(new Set<string>())
  const container=useRef<HTMLElement>(null)
  const previousReveal=useRef(reveal)
  const created=useRef<{path:string,focus:boolean}>(null)
  const active=documentPath&&within(item,documentPath)?explorerPath(documentPath.path):undefined
  const describe=(count:number)=>historical?count+' 个需求变更文件':changeCount(count)
  function expand(path:string){
    const parents=openParents(path)
    toggle(true)
    if(parents.length)setToggled(previous=>{
      const next=new Set(previous)
      for(const parent of parents){
        if(changesOnly)next.delete(parent)
        else next.add(parent)
      }
      return next
    })
  }
  useLayoutEffect(()=>{
    const focus=reveal!==previousReveal.current
    previousReveal.current=reveal
    if(!active||changesOnly)return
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
    const row=container.current?.querySelector<HTMLElement>('[data-entry-path="'+CSS.escape(entry.path)+'"]')
    if(!row)return
    created.current=null
    row.scrollIntoView({block:'nearest'})
    if(entry.focus)row.focus({preventScroll:true})
  },[project,active,toggled])

  function complete(draft:EntryDraft,path?:string){
    finish(draft,path)
    if(path){
      created.current={path,focus:draft.directory||!!draft.rename}
      if(draft.directory){
        select({project:item,path})
        expand(path)
      }
      return
    }
    requestAnimationFrame(()=>container.current?.querySelector<HTMLElement>(
      (draft.rename?'[data-entry-path="':'[data-directory-path="')+
      CSS.escape(explorerPath(draft.rename??draft.path))+'"]')?.focus({preventScroll:true}))
  }

  function creation(path:string){
    const location={project:item,path}
    if(!root||historical)return []
    return [
      {label:'新建文件',icon:FilePlus,run:()=>begin(location,false)},
      {label:'新建文件夹',icon:FolderPlus,run:()=>begin(location,true)}
    ]
  }

  function inlineCreation(path:string){
    if(draft?.path!==path||draft.rename)return
    return <EntryForm key={draft.key} draft={draft} finish={complete}/>
  }

  function inlineRename(path:string){
    if(!draft?.rename||explorerPath(draft.rename)!==path)return
    return <EntryForm key={draft.key} draft={draft} finish={complete}/>
  }

  function locateInManager(path:string){
    return root&&canReveal?{label:'在文件管理器中查看',icon:FolderOpen,run:()=>
      void revealProjectEntry(root,path).catch(error=>notify(String(error)))}:undefined
  }

  function pathActions(node:ExplorerNode){
    const {path}=node
    const directory=node.kind==='directory'
    const actual=directory?path:node.projectPath
    if(!root||!actual||historical)return []
    if(directory&&!project?.directories?.some(dir=>explorerPath(dir)===path)&&
      !project?.paths.some(file=>explorerPath(file).startsWith(path+'/')))return []
    const separator=root.includes('\\')?'\\':'/'
    return [
      {label:'重命名',icon:SquarePen,separate:true,run:()=>begin({project:item,path:openParents(path).at(-1)??''},directory,actual)},
      {label:'删除',icon:Trash2,run:()=>remove(item,actual)},
      locateInManager(actual),
      copy('复制绝对路径',root.replace(/[\\/]$/,'')+separator+path.replaceAll('/',separator))
    ]
  }

  function render(node:ExplorerNode){
    const {name,path}=node
    if(node.kind==='directory'){
      if(changesOnly&&!node.changed)return null
      const visible=changesOnly!==toggled.has(path)
      function toggleFolder(){
        if(!historical)select({project:item,path})
        const next=new Set(toggled)
        if(next.has(path))next.delete(path)
        else next.add(path)
        setToggled(next)
      }
      const description=describe(node.changed)
      const id=root&&planDirectoryName(path)
      const requirement=id&&w.requests.find(r=>r.id===id&&(r.primaryRoot??r.projectRoots?.[0])===root)
      const label=requirement?requirement.title+' · '+id.slice(0,8):name
      return <div key={'dir:'+path}>
        {inlineRename(path)??<button className="line ide-folder" data-entry-path={path} data-directory-path={path} aria-expanded={visible} aria-description={description}
          title={[requirement&&requirement.title,path,description].filter(Boolean).join('\n')} onClick={toggleFolder}
          {...menu(path,()=>[
            {label:visible?'收起文件夹':'展开文件夹',icon:visible?ChevronRight:ChevronDown,run:toggleFolder},
            ...creation(path),
            ...pathActions(node)
          ])}>{visible?<ChevronDown/>:<ChevronRight/>}<span>{label}</span><ChangedFiles count={node.changed}/></button>}
        {visible&&<div className="ide-children">{inlineCreation(path)}{node.children.map(render)}</div>}
      </div>
    }
    if(changesOnly&&!node.change&&!node.history)return null
    const diff=historical?'request':'git'
    const selected=active===path&&(!changesOnly||documentPath?.diff===diff)
    const doc={name:item.name,root,path:node.projectPath??path}
    const git=node.change&&decoration(node.change)
    const status=node.history?.length===1?node.history[0].snapshots.at(-1)?.status:undefined
    const mark=status?{mark:{added:'A',deleted:'D',modified:'M'}[status],tone:status}:git
    const description=node.history?.map(entry=>label(entry.task)).join('、')??git?.description
    const canOpen=historical?undefined:!!node.projectPath
    const openDiff=()=>openDocument({...doc,diff})
    const openSource=()=>openDocument(doc)
    function openFile(){
      if(!historical)select({project:item,path:openParents(path).at(-1)??''})
      if(changesOnly||git&&!canOpen)openDiff()
      else openSource()
    }
    return <div key={'file:'+path}>
      {inlineRename(path)??<button data-entry-path={path} className={'line ide-file'+(selected?' active':'')} aria-current={selected?'page':undefined}
        aria-description={description} title={description?path+'\n'+description:path}
        onClick={openFile} {...menu(path,()=>[
          changesOnly&&(canOpen??project?.paths.includes(path))?{label:'打开源码',icon:FileText,run:openSource}:undefined,
          (git||historical)&&root?{label:historical?'查看本需求变更':'查看 Git 差异',icon:FileDiff,run:openDiff}:undefined,
          ...pathActions(node)
        ])}>{fileIcon(name)}<span>{name}</span>
        {mark&&<small className="git-file-mark" data-tone={mark.tone} aria-hidden="true">{mark.mark}</small>}
        {node.history&&node.history.length>1&&<small className="git-file-count">{node.history.length} 任务</small>}
      </button>}
    </div>
  }
  const description=describe(item.changed)
  return <section className="ide-file-group" ref={container}>
    <div className="row project-root" {...menu(name,()=>[
      {label:open?'收起项目':'展开项目',icon:open?ChevronRight:ChevronDown,run:()=>toggle(!open)},
      ...creation(''),
      root&&!historical?{label:'刷新文件与 Git 状态',icon:RefreshCw,run:()=>refresh(root)}:false,
      locateInManager(''),
      {...copy('复制项目名称',name),separate:true},
      root?copy('复制项目路径',root):false
    ])}>
      <button className="line" data-directory-path="" aria-expanded={open} aria-description={description}
        title={description?(root||name)+'\n'+description:root||name} onClick={()=>{if(!historical)select({project:item,path:''});toggle(!open)}}>
        {open?<ChevronDown/>:<ChevronRight/>}<span>{name}</span><ChangedFiles count={item.changed}/>
      </button>
      {root&&!historical&&<button aria-label={'刷新 '+name} title="刷新文件与 Git 状态" onClick={()=>refresh(root)}><RefreshCw/></button>}
    </div>
    {open&&<div className="ide-children">
      {inlineCreation('')}
      {children.map(render)}
      {!children.length&&draft?.path!==''&&<p className="muted">{root&&!project?'未加载，可点击刷新':'暂无文件'}</p>}
      {!changesOnly&&project?.truncated&&<small className="amber">仅显示部分文件</small>}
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

export function FileTree({reveal=0,historyTree}:{reveal?:number,historyTree?:ExplorerProject[]}){
  const {w,r,projects,connect,files,scope,documentPath,loadProject,openDocument,notify,edit,refresh}=useApp()
  const {menu}=useSidebarMenu()
  const [collapsed,setCollapsed]=useState(new Set<string>())
  const [changesOnly,setChangesOnly]=useState(false)
  const [showHidden,setShowHidden]=useState(false)
  const [collapsedChanges,setCollapsedChanges]=useState(new Set<string>())
  const [liveOpen,setLiveOpen]=useState(true)
  const [historyOpen,setHistoryOpen]=useState(true)
  const [draft,setDraft]=useState<EntryDraft>()
  const [selected,select]=useState<Location>()
  const [buttonReveal,setButtonReveal]=useState(0)
  const draftKey=useRef(0)
  useLayoutEffect(()=>select(undefined),[documentPath,reveal,buttonReveal])
  function toggle(id:string,open:boolean,update=setCollapsed){
    update(previous=>{
      if(previous.has(id)!==open)return previous
      const next=new Set(previous)
      if(open)next.delete(id)
      else next.add(id)
      return next
    })
  }
  const signature=JSON.stringify([scope,files.map(d=>[d.name,d.root,d.path])])
  const roots=useMemo(()=>projectTree(scope,projects,files),[projects,signature])
  const visibleRoots=useMemo(()=>visibleProjectTree(roots,showHidden),[roots,showHidden])
  const changedRoots=roots.filter(item=>item.changed)
  const records=historyTree?.map(item=>({...item,id:'history:'+item.id,project:projects.find(p=>p.root===item.root)}))??[]
  const historyCount=records.reduce((sum,item)=>sum+item.changed,0)
  const count=changedRoots.reduce((sum,item)=>sum+item.changed,0)
  const current=roots.find(root=>documentPath&&within(root,documentPath))
  const locate=reveal+buttonReveal
  const previousReveal=useRef(locate)
  useLayoutEffect(()=>{
    if(previousReveal.current===locate)return
    previousReveal.current=locate
    setChangesOnly(false)
    if(current&&documentPath){
      const path=explorerPath(documentPath.path)
      const hidden=current.project?.hiddenPaths??[]
      if([...openParents(path),path].some(part=>hidden.includes(part)))setShowHidden(true)
    }
  },[locate])
  const context=roots.find(root=>root.id===selected?.project.id)
  const fallback=roots.find(root=>root.root)
  const location=context?.root?{project:context,path:selected!.path}:
    current?.root?{project:current,path:explorerPath(documentPath!.path).split('/').slice(0,-1).join('/')}:
    fallback?{project:fallback,path:''}:undefined
  function projectBranch(project:ExplorerProject){
    const branch=w.chat<0?r?.gitFlow?.workspaces.find(p=>p.workspaceRoot===project.root)?.branch:undefined
    return branch??project.project?.branch
  }
  function begin(location:Location,directory:boolean,rename?:string,changes=changesOnly){
    setChangesOnly(changes)
    if(changes)setLiveOpen(true)
    select(location)
    setDraft({...location,changesOnly:changes,directory,key:++draftKey.current,branch:projectBranch(location.project),rename})
  }
  function finish(draft:EntryDraft,path?:string){
    setDraft(current=>current===draft?undefined:current)
    if(!path)return
    const {name,root}=draft.project
    if(draft.rename){
      edit(()=>syncProjectEntry(w,root!,draft.rename!,path))
      refresh(root!)
      return
    }
    if(!draft.directory)openDocument({name,root,path},isMarkdown(path)||/\.html?$/i.test(path)?undefined:1,0)
    void loadProject(root!,true).catch(error=>notify('已创建 '+path+'，刷新项目失败 · '+String(error)))
  }
  async function remove(project:ExplorerProject,path:string){
    const root=project.root!
    try{
      await deleteProjectEntry(root,path,projectBranch(project))
      edit(()=>syncProjectEntry(w,root,path))
      select(current=>current?.project.id===project.id&&(current.path===path||current.path.startsWith(path+'/'))?undefined:current)
      refresh(root)
    }catch(error){notify(String(error))}
  }
  const solo=w.chats[w.chat]
  const home=!solo&&!w.requests[w.active]
  const hiddenLabel=showHidden?'不显示隐藏文件':'显示隐藏文件'
  function headingMenu(changes:boolean){
    const items=changes?[...changedRoots,...records]:roots
    const folded=changes?collapsedChanges:collapsed
    const update=changes?setCollapsedChanges:setCollapsed
    const inChanges=changes&&!!location&&items.some(item=>item.id===location.project.id&&
      (!location.path||item.project?.changes?.some(file=>explorerPath(file.path).startsWith(location.path+'/'))))
    return menu(changes?'变更文件':'项目文件',()=>[
      home&&{label:'添加本地项目',icon:FolderOpen,run:()=>connect()},
      location&&{label:'新建文件',icon:FilePlus,run:()=>begin(location,false,undefined,inChanges)},
      location&&{label:'新建文件夹',icon:FolderPlus,run:()=>begin(location,true,undefined,inChanges)},
      current&&{label:'定位当前文件',icon:LocateFixed,run:()=>setButtonReveal(count=>count+1)},
      items.some(item=>!folded.has(item.id))&&{label:'收起全部项目',icon:ChevronRight,run:()=>update(new Set(items.map(item=>item.id)))},
      items.some(item=>folded.has(item.id))&&{label:'展开全部项目',icon:ChevronDown,run:()=>update(new Set())}
    ])
  }
  function projectList(items:ExplorerProject[],changes:boolean,historical=false){
    const folded=changes?collapsedChanges:collapsed
    const update=changes?setCollapsedChanges:setCollapsed
    return items.map(item=><ProjectRoot key={item.id} item={item} changesOnly={changes} historical={historical}
      open={!folded.has(item.id)} toggle={open=>toggle(item.id,open,update)}
      reveal={changes?0:locate} draft={draft?.changesOnly===changes&&draft.project.id===item.id?draft:undefined}
      begin={begin} finish={finish} remove={remove} select={select}/>)
  }
  return <aside className="ide-file-tree" aria-label="项目文件" data-changes={changesOnly}>
    <div className="sectionTitle ide-file-heading" tabIndex={!home&&roots.length?0:undefined} {...headingMenu(false)}>
      <button className="ide-panel-title" aria-expanded={!changesOnly} onClick={()=>setChangesOnly(false)}>
        <ChevronRight/>项目文件
      </button>
      {!changesOnly&&<>
        <button aria-label="显示隐藏文件" title={hiddenLabel} aria-pressed={showHidden} onClick={()=>setShowHidden(!showHidden)}>
          {showHidden?<Eye/>:<EyeOff/>}
        </button>
        {location&&<>
          <button aria-label="新建文件" title={'新建文件 · '+locationLabel(location)} onClick={()=>begin(location,false)}><FilePlus/></button>
          <button aria-label="新建文件夹" title={'新建文件夹 · '+locationLabel(location)} onClick={()=>begin(location,true)}><FolderPlus/></button>
        </>}
        {roots.length>0&&<button aria-label="定位当前文件" title="定位当前文件" disabled={!current}
          onClick={()=>setButtonReveal(count=>count+1)}><LocateFixed/></button>}
        {home&&<button aria-label="添加本地项目" title="添加本地项目" onClick={()=>connect()}><FolderOpen/></button>}
      </>}
    </div>
    <div className="ide-file-list" aria-hidden={changesOnly} inert={changesOnly} onKeyDown={navigate}>
      {projectList(visibleRoots,false)}
      {!roots.length&&<p className="muted">{home?'尚未添加项目':solo?'在左栏关联项目':'当前需求未关联项目'}</p>}
    </div>
    <div className="sectionTitle ide-file-heading ide-changes-heading" {...headingMenu(true)}>
      <button className="ide-panel-title" aria-label="变更文件" aria-expanded={changesOnly} onClick={()=>setChangesOnly(true)}>
        <ChevronRight/>变更文件{!historyTree&&<ChangedFiles count={count}/>}
      </button>
    </div>
    <div className="ide-file-list" aria-hidden={!changesOnly} inert={!changesOnly} onKeyDown={navigate}>
      <button className="line change-group" aria-expanded={liveOpen} onClick={()=>setLiveOpen(!liveOpen)}>
        {liveOpen?<ChevronDown/>:<ChevronRight/>}<span>未提交</span><ChangedFiles count={count}/>
      </button>
      {liveOpen&&(count?projectList(changedRoots,true):<p className="muted">暂无未提交变更</p>)}
      {historyTree&&<>
        <button className="line change-group" aria-expanded={historyOpen} onClick={()=>setHistoryOpen(!historyOpen)}>
          {historyOpen?<ChevronDown/>:<ChevronRight/>}<span>本需求变更</span><ChangedFiles count={historyCount}/>
        </button>
        {historyOpen&&(historyCount?projectList(records,true,true):<p className="muted">暂无任务变更记录</p>)}
      </>}
    </div>
  </aside>
}
