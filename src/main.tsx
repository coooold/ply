import {selectDocument,sessionEditor} from './domain/sessionEditor.ts'
import {bindChatProject,requestScope,setRequestProjects} from './domain/directories.ts'
import {FolderOpen,MessageSquare,Plus} from 'lucide-react'
import {useEffect,useMemo,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {I18nProvider,useI18n} from './i18n/index.ts'
import {createI18n,errorText} from './i18n/messages.ts'
import {defaultWorkspaceName,schedule,get,thread,type Task,type Workspace,type Request,type SoloChat,type EditorTarget,type EditorTheme} from './domain/workflow.ts'
import {trackPlanning} from './domain/planning.ts'
import {useProjects} from './ui/useProjects'
import {syncPlans} from './application/planActions.ts'
import {planRequestId} from './domain/planFiles.ts'
import {chooseProject,finishProject,type Project} from './platform/projects'
import {Actions} from './ui/Actions'
import {agentAvailability,invoke,load,persist,saveConversationOptions,storageInfo,exportSource,type AgentAvailability} from './platform/persistence'
import {ProjectDialog,type Selection} from './ui/ProjectDialog'
import {Navigation} from './ui/Navigation'
import {Chat} from './ui/Chat'
import {WorkspaceLayout} from './ui/WorkspaceLayout'
import {TaskChanges} from './ui/TaskChanges'
import {recoverRuns} from './domain/taskRuns.ts'
import {useAutoMerge} from './ui/useAutoMerge'
import {useSessionActions} from './ui/sessionActions'
import {Editor} from './ui/Editor'
import {Dialogs} from './ui/Dialogs'
import {Context,type Modal,type LiveJob,type HistoryJump,type TaskChangesMode} from './ui/context'
import {appearance} from './ui/Settings'
import './style.css'
import './preferences.css'
import './projects.css'
import './ui/editor-theme.css'

function StartChat({onStart,onAddProject}:{onStart:()=>void,onAddProject?:()=>void}){
  const {t}=useI18n()
  const title=t('chat.emptyTitle')
  return <section id="workspace-chat" className="chat start-chat" aria-label={title}>
    <div className="row chatHead"><MessageSquare aria-hidden="true"/>{title}</div>
    <div className="workspace-start">
      <p>{t('chat.emptyHint')}</p>
      <div className="row">
        <button className="btn" onClick={onStart}><Plus aria-hidden="true"/>{t('chat.startConversation')}</button>
        {onAddProject&&<button className="btn" onClick={onAddProject}><FolderOpen aria-hidden="true"/>{t('sidebar.addLocalProject')}</button>}
      </div>
    </div>
  </section>
}

function App({initial,test}:{initial:Workspace,test:boolean}){
  const w=initial
  const locale=w.settings.locale
  useEffect(()=>{
    document.documentElement.lang=locale
  },[locale])
  const [viewingChanges,setViewingChanges]=useState<{task:Task,mode:TaskChangesMode,rev:number,key:number}>()
  const changesSequence=useRef(0)
  function showChanges(task?:Task,mode:TaskChangesMode='changes'){
    setViewingChanges(task?{task,mode,rev:task.rev,key:++changesSequence.current}:undefined)
  }
  const [historyJump,setHistoryJump]=useState<HistoryJump>()
  const [running,setRunning]=useState<LiveJob[]>([])
  const [available,setAvailable]=useState<AgentAvailability>()
  const {projects,remember,load:loadProject,forget:forgetProjects}=useProjects(w)
  const session=sessionEditor(w)
  const {documentPath,editor}=session
  const project=projects.find(p=>p.root===documentPath?.root)
  const preview=project&&documentPath?{project,path:documentPath.path}:null
  const [jump,setJump]=useState<{tab:EditorTarget,line:number,character:number}>()
  const [selection,review]=useState<Selection|null>(null)
  const [locked,lock]=useState(false),working=useRef(false)
  const [,redraw]=useState(0),[dialog,setDialog]=useState<Modal|null>(null)
  const [initialBrief,setBrief]=useState('')
  const [editorThemePreview,setEditorThemePreview]=useState<EditorTheme>()
  const editorTheme=editorThemePreview??w.settings.editorTheme
  const modalSequence=useRef(0)
  const owner=modalSequence.current
  function modal(kind:Modal|null,brief=''){
    // An async save may finish after a new dialog has replaced its owner.
    if(kind===null&&owner!==modalSequence.current){redraw(k=>k+1);return}
    modalSequence.current++
    setEditorThemePreview(undefined)
    setBrief(brief)
    setDialog(kind)
  }
  const [notice,notify]=useState(''),[warning,report]=useState('')
  const last=useRef(-1000)
  const r=w.requests[w.active],t=r&&get(r,r.selected),jobs=schedule(w)
  const solo=w.chat>=0
  const emptyHome=!solo&&!r&&!(w.projects??[]).some(p=>p.root&&!p.folder)
  const chatOnly=solo&&!session.scope.some(project=>project.root)
  const primary=projects.find(p=>p.root===(r?.primaryRoot??r?.projectRoots?.[0]))
  const activePlan=documentPath?.root&&planRequestId(documentPath.path)===r?.id?documentPath:undefined
  useEffect(()=>{
    if(!solo&&r&&primary)void syncPlans(r,edit).catch(error=>notify(String(error)))
  },[solo,r,primary,activePlan])
  function edit(fn:()=>void){
    try{
      trackPlanning(w,fn)
      redraw(k=>k+1)
      persist(w,report)
      return true
    }catch(e){notify(errorText(e,createI18n(w.settings.locale).t));return false}
  }
  function newChat(){
    edit(()=>{
      w.chats.unshift({...thread(w.settings.chat),title:'新会话',untitled:true})
      w.chat=0
      w.hideChats=false
    })
  }
  async function exclusive(fn:()=>Promise<void>){
    if(working.current)return
    working.current=true;lock(true)
    try{await fn()}catch(e){notify(String(e))}
    finally{working.current=false;lock(false)}
  }
  function activate(p:Project,bindChat?:SoloChat|Request){
    if(p.folder||!p.root)return notify('只能关联 Git 仓库根目录。')
    remember(p)
    const linked=edit(()=>{
      const {name,root,folder}=p
      w.projects=[{name,root,folder},...(w.projects||[]).filter(x=>x.root!==root)]
      if(!bindChat)return
      if('tasks' in bindChat){
        const scope=requestScope(bindChat)
        const i=scope.findIndex(x=>x.root===root||(!x.root&&x.name.toLowerCase()===name.toLowerCase()))
        scope[i<0?scope.length:i]={name,root}
        setRequestProjects(bindChat,scope)
      }else bindChatProject(bindChat,{name,root})
    })
    if(linked&&bindChat&&'tasks' in bindChat&&(solo||bindChat!==r))
      void syncPlans(bindChat,edit).catch(error=>notify(String(error)))
  }
  function refresh(root:string){
    void exclusive(()=>loadProject(root,true))
  }
  function connect(bindChat?:SoloChat|Request){
    void exclusive(async()=>{
      try{
        const project=await chooseProject()
        if(project?.folder)throw Error('只能关联 Git 仓库根目录。')
        if(project)review({project,bindChat})
      }catch(e){review({error:String(e),bindChat})}
    })
  }
  function finish(name?:string,retry=false){
    if(!selection)return
    const {project,bindChat}=selection
    exclusive(async()=>{
      try{
        if(project)await finishProject(project.root,!!name)
        review(null)
        if(project&&name)activate({...project,name},bindChat)
        if(retry){
          const next=await chooseProject()
          if(next)review({project:next,bindChat})
        }
      }catch(e){review({error:String(e),bindChat})}
    })
  }
  function openDocument(path:EditorTarget,line?:number,character=0){
    showChanges(undefined)
    modal(null)
    edit(()=>{
      const tab=selectDocument(editor,path)
      setJump(line?{tab,line,character}:undefined)
    })
  }
  useEffect(()=>{
    function keydown(e:KeyboardEvent){
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==='a'&&e.target instanceof Element&&
        (e.target===document.body||getComputedStyle(e.target).userSelect==='none')){
        e.preventDefault()
        return
      }
      if(e.repeat||e.isComposing||dialog||selection||working.current||document.querySelector("dialog[open]"))return
      if((e.ctrlKey||e.metaKey)&&e.key===','){e.preventDefault();modal('settings');return}
      if(e.key!=='Shift'||e.ctrlKey||e.metaKey||e.altKey){last.current=-1000;return}
      if(e.timeStamp-last.current<420){last.current=-1000;modal('search')}else last.current=e.timeStamp
    }
    window.addEventListener('keydown',keydown)
    return ()=>window.removeEventListener('keydown',keydown)
  },[dialog,selection])
  useEffect(()=>{if(notice){const id=setTimeout(()=>notify(''),3600);return ()=>clearTimeout(id)}},[notice])
  useEffect(()=>{storageInfo().then(([, ,error])=>{
    if(error)notify('主工作目录迁移失败，仍使用原目录。请在设置中查看详情。')
  }).catch(()=>{})},[])
  useEffect(()=>{agentAvailability().then(setAvailable).catch(()=>{})},[])
  useEffect(()=>{
    document.querySelector('.child.active, .sidebar-flow-row[data-selected="true"] > .sidebar-flow-line')?.scrollIntoView({block:'nearest'})
  },[w.active,w.panel,r?.selected,r?.activeNode,solo])
  useEffect(()=>{
    const root=document.getElementById('app')!
    root.classList.toggle('compact',w.settings.compact)
    root.classList.toggle('wrapped',w.settings.wrap)
    for(const [key,value] of Object.entries(appearance(w.settings)))root.style.setProperty(key,String(value))
  },[w.settings])
  const actions=useSessionActions({w,edit,running,setRunning,loadProject,notify,locked,exclusive,showChanges,modal,saveConversationOptions})
  const changesOpen=viewingChanges?.task===t&&!solo&&!r?.activeNode?viewingChanges:undefined
  useEffect(()=>{if(!changesOpen&&viewingChanges)setViewingChanges(undefined)},[changesOpen,viewingChanges])
  const {t:translate}=useMemo(()=>createI18n(locale),[locale])
  const name=w.settings.workspace===defaultWorkspaceName?translate('sidebar.localWorkspace'):w.settings.workspace
  const workspaceName=test?translate('sidebar.testWorkspace',{name}):name
  const controller={workspaceName,...actions,newChat,forgetProjects,showChanges,historyJump,setHistoryJump,w,r,t,jobs,edit,modal,initialBrief,notify,projects,connect,refresh,loadProject,preview,...session,jump,openDocument,locked,exclusive,running,setRunning,available}
  useAutoMerge(controller)
  return <I18nProvider locale={locale}><Context.Provider value={controller}>
    <WorkspaceLayout locked={locked} widths={w.panelWidths}
      onResize={({panel,width})=>edit(()=>{w.panelWidths={...w.panelWidths,[panel]:width}})}
      sidebar={<Navigation/>}
      chat={solo||t?<Chat/>:<StartChat onStart={newChat} onAddProject={emptyHome?()=>connect():undefined}/>}
      work={chatOnly||emptyHome?undefined:changesOpen?<TaskChanges key={changesOpen.key} request={r} task={changesOpen.task}
        mode={changesOpen.mode} rev={changesOpen.rev} onClose={()=>showChanges()}/>:<Editor editorTheme={editorTheme}/>}/>
    {dialog&&(typeof dialog==='object'?<Actions {...dialog}/>:<Dialogs key={dialog} kind={dialog} previewEditorTheme={setEditorThemePreview}/>)}
    {selection&&<ProjectDialog key={selection.project?.root??'error'} selection={selection} finish={finish}/>}
    {locked&&<div className="ioLock" role="status">正在核对工作区…</div>}
    {(notice||warning)&&<div className="toast" popover="manual" ref={el=>{if(el&&!el.matches(':popover-open'))el.showPopover()}} role="status">{warning||notice}{warning&&<button onClick={()=>exportSource(JSON.stringify(w))}>导出备份</button>}</div>}
  </Context.Provider></I18nProvider>
}
const root=createRoot(document.getElementById('app')!)
async function start(){
  const [w,id]=await Promise.all([load(),invoke<string>('plugin:app|identifier')])
  const test=id.startsWith('app.ply.dev')||id.startsWith('app.ply.smoke')
  if(recoverRuns(w))persist(w,console.error)
  root.render(<App initial={w} test={test}/>)
}
start().catch(e=>root.render(<p role="alert">无法打开工作区 · {String(e)}</p>))
