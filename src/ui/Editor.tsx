import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {SquarePen,Eye,CodeXml,ExternalLink,FileText,FileDiff,FolderOpen,Save,X,ArrowLeft,ArrowRight,Braces,ListTree,RefreshCw,LocateFixed,PanelRightClose,CopyX} from 'lucide-react'
import {useSidebarMenu} from './SidebarMenu'
import {diffLines} from 'diff'
import {useApp} from './context'
import {useI18n} from '../i18n/index.ts'
import {attributeChanges} from '../domain/taskRuns.ts'
import {snapshot,type FileChange} from '../platform/taskChanges.ts'
import {affected,done,label,invalidate,type DocumentPath,type EditorTab,type EditorTheme,type Source} from '../domain/workflow.ts'
import {readPlan} from '../platform/planStorage.ts'
import {incompletePlan,planDocument,requestReviewReportPath} from '../domain/planFiles.ts'
import {savePlan} from '../application/planActions.ts'
import {closeDocument} from '../domain/sessionEditor.ts'
import {sameDocument} from '../domain/documents.ts'
import {explorerPath,requestChangeTree,requestFileHistory} from '../domain/explorer.ts'
import {exportSource,flush,invoke} from '../platform/persistence'
import {openProjectHtml,readFile,readProjectDiff} from '../platform/projects'
import {TaskFilePreview} from './TaskChanges'
import {FileTree} from './ProjectFiles'
import {CodeEditor,type CodeActions} from './CodeEditor'
import {MarkdownEditor,MarkdownMode,isMarkdown} from './MarkdownEditor'
import type {Position,Destination} from './editorIntelligence'
import './editor-tabs.css'

export function Changes({f,after=f.text,before=f.base}:{f:Source,after?:string,before?:string}){
  const diff=diffLines(before.replaceAll('\r\n','\n'),after.replaceAll('\r\n','\n'),{maxEditLength:1200})
  if(!diff)return <p>变更量过大，请分别查看原文件和修改后内容。</p>
  const counts=(key:'added'|'removed')=>diff.reduce((n,x)=>n+(x[key]?x.count:0),0)
  return <section className="patch">
    <div className="row"><b>{f.path}</b><span className="green">+{counts('added')}</span><span className="amber">−{counts('removed')}</span></div>
    {!counts('added')&&!counts('removed')?<p className="dim">与基线一致</p>:<pre>{diff.map((d,i)=><span key={i} className={d.added?'add':d.removed?'del':''}>{d.value.replace(/\n$/,'').split('\n').map(l=>(d.added?'+ ':d.removed?'− ':'  ')+l+'\n').join('')}</span>)}</pre>}
  </section>
}

function GitDiff({doc}:{doc:EditorTab}){
  const {projects,openDocument,refresh}=useApp()
  const project=projects.find(p=>p.root===doc.root)
  const change=project?.changes?.find(item=>item.path===doc.path)
  const deleted=change&&!project?.paths.includes(doc.path)
  const [source,setSource]=useState<Source>()
  const [error,fail]=useState('')
  useEffect(()=>{
    let active=true
    fail('')
    readProjectDiff(doc.root!,doc.path).then(value=>{if(active)setSource(value)})
      .catch(e=>{if(active){setSource(undefined);fail(String(e))}})
    return ()=>{active=false}
  },[doc,project])
  return <section className="file-pane git-diff" role="tabpanel" aria-label={'Git 差异 · '+doc.path}>
    <div className="row file-toolbar"><FileDiff/><span title={doc.root+' / '+doc.path}>{doc.name} · HEAD → 工作区</span>
      {!deleted&&<button title="打开原文件" aria-label="打开原文件" onClick={()=>openDocument({name:doc.name,root:doc.root,path:doc.path})}><FileText/></button>}
      <button title="刷新差异" aria-label="刷新差异" onClick={()=>refresh(doc.root!)}><RefreshCw/></button></div>
    <div className="content">
      {change?.originalPath&&<p className="dim">{change.originalPath} → {doc.path}</p>}
      {source?<Changes f={source}/>:<p className="muted" role="status">{error||'正在读取差异…'}</p>}</div>
  </section>
}

type Tab={view:number;name:string;dirty:boolean;title:string;diff:boolean}
function TabTitle({name,dirty,diff}:Tab){
  const Icon=diff?FileDiff:FileText
  return <><Icon aria-hidden="true"/><span>{name}</span>{dirty&&<i className="unsaved-tab" aria-hidden="true">•</i>}</>
}

function EditorTabs({close,reveal}:{close:(...tabs:EditorTab[])=>void,reveal:(tab:EditorTab)=>void}){
  const bar=useRef<HTMLDivElement>(null),measure=useRef<HTMLDivElement>(null)
  const [widths,setWidths]=useState<{available:number;more:number;tabs:number[]}>({available:Infinity,more:0,tabs:[]})
  const nextFocus=useRef<number|null>(null)
  const {tabs:files,documentPath,openDocument,projects}=useApp()
  const {menu,copy}=useSidebarMenu()
  const active=files.indexOf(documentPath!)
  const suffix=(file:EditorTab)=>file.diff==='request'?' · 本需求变更':file.diff?' · Git 差异':''
  const names=files.map(file=>explorerPath(file.path).split('/').at(-1)!+suffix(file))
  const tabs=files.map((file,view)=>{
    const name=names[view],title=file.name+' / '+file.path+suffix(file)
    return {view,name:names.indexOf(name)===names.lastIndexOf(name)?name:title,dirty:file.draft!==undefined,title,diff:!!file.diff}
  })
  function tabMenu(view:number){
    const tab=files[view],{root,name,path}=tab
    const project=projects.find(p=>p.root===root)
    const separator=root?.includes('\\')?'\\':'/'
    return menu(tabs[view].title,()=>[
      {label:'关闭',icon:X,run:()=>close(tab)},
      files.length>1&&{label:'关闭其他标签页',icon:CopyX,run:()=>close(...files.filter(f=>f!==tab))},
      view<files.length-1&&{label:'关闭右侧标签页',icon:PanelRightClose,run:()=>close(...files.slice(view+1))},
      {label:'关闭全部标签页',icon:X,run:()=>close(...files)},
      {label:'定位当前文件',icon:LocateFixed,separate:true,run:()=>reveal(tab)},
      !tab.diff&&project?.changes?.some(change=>change.path===path)&&{label:'查看 Git 差异',icon:FileDiff,run:()=>openDocument({name,root,path,diff:'git'})},
      !!tab.diff&&project?.paths.includes(path)&&{label:'打开原文件',icon:FileText,run:()=>openDocument({name,root,path})},
      {...copy('复制相对路径',path),separate:true},
      root?copy('复制绝对路径',root.replace(/[\\/]$/,'')+separator+path.replaceAll('/',separator)):false
    ])
  }
  const open=tabs.map(tab=>tab.view)
  const sizes=tabs.map((tab,index)=>widths.tabs[index]??Math.min(184,28+tab.name.length*8))
  const needsMore=sizes.reduce((sum,size)=>sum+size,0)>widths.available
  const shown=new Set([active])
  let available=widths.available-(needsMore?widths.more:0)-sizes[open.indexOf(active)]
  for(const [index,tab] of tabs.entries()){
    if(tab.view!==active&&sizes[index]<=available){shown.add(tab.view);available-=sizes[index]}
  }
  const overflow=tabs.filter(tab=>!shown.has(tab.view))
  const signature=JSON.stringify(tabs)
  useLayoutEffect(()=>{
    const container=bar.current!,track=measure.current!
    const read=()=>{
      const available=container.clientWidth
      const sizes=Array.from(track.children,child=>Math.ceil(child.getBoundingClientRect().width))
      const [more,...tabs]=sizes
      setWidths(previous=>previous.available===available&&previous.more===more&&previous.tabs.length===tabs.length&&
        previous.tabs.every((width,i)=>width===tabs[i])?previous:{available,more,tabs})
    }
    const observer=new ResizeObserver(read)
    observer.observe(container)
    observer.observe(track)
    read()
    return ()=>observer.disconnect()
  },[signature])
  useLayoutEffect(()=>{
    if(nextFocus.current!==active)return
    const button=bar.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
    if(button){button.focus();nextFocus.current=null}
  })
  function choose(view:number){
    nextFocus.current=view
    openDocument(files[view])
  }
  return <div className="tabs editor-tabs" ref={bar}>
    <div className="editor-tabstrip" role="tablist" aria-label="编辑器标签">
      {tabs.filter(tab=>shown.has(tab.view)).map(tab=>{
        const {view,name}=tab,selected=view===active
        return <div className={'editor-tab'+(selected?' current':'')} key={view} {...tabMenu(view)}
          onAuxClick={event=>{if(event.button===1)close(files[view])}}>
          <button type="button" role="tab" aria-label={name} aria-description={tab.dirty?'未保存改动':undefined}
            aria-selected={selected} tabIndex={selected?0:-1} title={tab.title} onClick={()=>choose(view)}
            onKeyDown={event=>{
              const i=open.indexOf(view)
              const next=event.key==='ArrowRight'?open[(i+1)%open.length]:event.key==='ArrowLeft'?open[(i+open.length-1)%open.length]:
                event.key==='Home'?open[0]:event.key==='End'?open.at(-1):undefined
              if(next!==undefined){event.preventDefault();choose(next)}
            }}><TabTitle {...tab}/></button>
          <button type="button" title={'关闭 '+name} aria-label={'关闭 '+name} onClick={()=>close(files[view])}><X/></button>
        </div>
      })}
    </div>
    {overflow.length>0&&<select className="editor-tabs-more" aria-label="更多文件" title="更多文件" value="" onChange={event=>{
      const selected=overflow.find(tab=>String(tab.view)===event.currentTarget.value)
      if(selected)choose(selected.view)
    }}><option value="" disabled>更多</option>{overflow.map(tab=><option key={tab.view} value={tab.view}>{tab.name}</option>)}</select>}
    <div className="editor-tabs-measure" ref={measure} aria-hidden="true" inert>
      <select className="editor-tabs-more" tabIndex={-1}><option>更多</option></select>
      {tabs.map(tab=><div className="editor-tab" key={tab.view}>
        <button type="button"><TabTitle {...tab}/></button>
        <button type="button"><X/></button>
      </div>)}
    </div>
  </div>
}

type Place=DocumentPath&Position
const jumps=new WeakMap<object,{back:Place[],forward:Place[]}>()
const sourceTabs=new WeakSet<EditorTab>()
const planModes=new WeakMap<EditorTab,'preview'|'edit'|'source'>()

function HtmlPreview({text,title,openLine}:{text:string,title:string,openLine?:(root:string,path:string,line:number)=>void}){
  const lineObserver=useRef<MutationObserver | undefined>(undefined)
  useLayoutEffect(()=>()=>lineObserver.current?.disconnect(),[])
  const latestOpenLine=useRef(openLine)
  useLayoutEffect(()=>{latestOpenLine.current=openLine},[openLine])
  const srcDoc=useMemo(()=>{
    // Packaged Tauri builds add a style nonce to the CSP inherited by srcdoc.
    const nonce=document.querySelector<HTMLStyleElement>('#ply-startup-style')?.nonce
    if(!nonce&&!text.includes('#'))return text
    const doc=new DOMParser().parseFromString(text,'text/html')
    if(nonce)for(const style of doc.querySelectorAll('style'))style.setAttribute('nonce',nonce)
    // A srcdoc frame resolves bare fragments against the parent application's URL.
    for(const link of doc.querySelectorAll('a[href^="#"]'))link.setAttribute('href','about:srcdoc'+link.getAttribute('href'))
    return (doc.doctype?'<!doctype html>':'')+doc.documentElement.outerHTML
  },[text])
  return <iframe className="html-preview" title={title} sandbox={openLine?'allow-same-origin':''} srcDoc={srcDoc}
    onLoad={openLine?event=>{
      lineObserver.current?.disconnect()
      const doc=event.currentTarget.contentDocument
      if(!doc||doc.URL.split('#',1)[0]!=='about:srcdoc')return
      // WebKit suppresses even parent-installed click listeners in a scriptless
      // sandbox. Native disclosure still works; observe its state from Ply.
      const observer=new MutationObserver(records=>{
        for(const record of records){
          const toggle=record.target as HTMLDetailsElement
          if(!toggle.open)continue
          toggle.open=false
          const link=toggle.firstElementChild
          const file=toggle.closest('[data-ply-root][data-ply-path]')
          const root=file?.getAttribute('data-ply-root'),path=file?.getAttribute('data-ply-path')
          const line=link?.getAttribute('data-ply-line')??'',number=Number(line)
          if(root&&path&&/^[1-9]\d*$/.test(line)&&Number.isSafeInteger(number))latestOpenLine.current?.(root,path,number)
        }
      })
      lineObserver.current=observer
      for(const link of doc.querySelectorAll(':is(.prr,.ply-plan) a[data-ply-line]')){
        const toggle=doc.createElement('details'),summary=doc.createElement('summary')
        for(const attr of ['class','title','aria-label','data-ply-line']){
          const value=link.getAttribute(attr)
          if(value)summary.setAttribute(attr,value)
        }
        summary.append(...link.childNodes)
        toggle.append(summary)
        link.replaceWith(toggle)
        observer.observe(toggle,{attributes:true,attributeFilter:['open']})
      }
    }:undefined}/>
}

function PlanPreview({text,projects,openLine}:{text:string,projects:readonly {name:string;root?:string}[],openLine:(root:string,path:string,line:number)=>void}){
  const {t:tr}=useI18n()
  const localProjects=projects.flatMap(({name,root})=>root?[{name,root}]:[])
  const projectRefs=JSON.stringify(localProjects)
  const [result,setResult]=useState<{text:string;projectRefs:string;html?:string}>()
  useEffect(()=>{
    let active=true
    import('./planPreview').then(({renderPlanPreview})=>renderPlanPreview(text,localProjects))
      .then(html=>{if(active)setResult({text,projectRefs,html})})
      .catch(()=>{if(active)setResult({text,projectRefs})})
    return ()=>{active=false}
  },[text,projectRefs])
  const current=result?.text===text&&result.projectRefs===projectRefs?result:undefined
  return current?.html?<HtmlPreview title={tr('editor.preview')} text={current.html} openLine={openLine}/>:
    <p className="muted" role="status">{tr(current?'editor.previewFailed':'editor.previewLoading')}</p>
}

function FileContent({tab,editorTheme}:{tab:EditorTab,editorTheme:EditorTheme}){
  const {w,r,t,projects,files,running,edit,notify,exclusive,jump,loadProject,editor,openDocument,scope}=useApp()
  const {t:tr}=useI18n()
  const code=useRef<CodeActions>(null)
  const [,redraw]=useState(0)
  const markdown=isMarkdown(tab.path)
  const html=/\.html?$/i.test(tab.path)
  const appliedJump=useRef<typeof jump>(undefined)
  const history=jumps.get(editor)??{back:[],forward:[]}
  const visible=(item:Place)=>item.root?scope.some(p=>p.root===item.root):files.some(f=>sameDocument(f,item))
  const canBack=()=>history.back.some(visible),canForward=()=>history.forward.some(visible)
  function travel(stack:Place[],other:Place[]){
    const i=stack.findIndex(visible)
    if(i<0)return false
    const {name,root,path}=tab
    other.unshift({name,root,path,...(code.current?.position()??{line:0,character:0})})
    const target=stack[i]
    stack.splice(0,i+1)
    openDocument(target,target.line+1,target.character)
    return true
  }
  const back=()=>travel(history.back,history.forward)
  const forward=()=>travel(history.forward,history.back)
  function navigate(from:Position,to:Destination){
    const {root,name,path}=tab
    history.back.unshift({root,name,path,...from})
    history.forward.length=0
    jumps.set(editor,history)
    openDocument({root,name,path:to.path},to.line+1,to.character)
  }
  const [loaded,setLoaded]=useState<{tab:EditorTab,source?:Source,error?:string}>()
  const [diff,showDiff]=useState<EditorTab>()
  const project=projects.find(p=>p.root===tab.root)
  const expectedBranch=w.chat<0?r?.gitFlow?.workspaces.find(p=>p.workspaceRoot===tab.root)?.branch:undefined
  const folder=!!w.projects?.find(p=>p.root===tab.root)?.folder
  const doc=files.find(f=>sameDocument(f,tab))
  const plan=doc?.task?.kind==='设计'&&planDocument(doc.source.path)?doc:undefined
  const report=html&&w.chat<0&&r?requestReviewReportPath(r):undefined
  const reviewing=!!report&&sameDocument(report,tab)
  function openPreviewLine(root:string,path:string,line:number){
    const project=scope.find(p=>p.root===root)
    if(!project||/^(?:[\\/]|[a-z]:)/i.test(path)||path.split(/[\\/]/).includes('..'))return
    openDocument({name:project.name,root,path},line)
  }
  const flow=r?.flow
  const designNode=plan&&flow?.definition.nodes.find(node=>node.document&&planDocument(node.document)===planDocument(plan.source.path))
  const designChannel=designNode&&flow?.sessions[designNode.id]
  const writing=running.find(job=>(tab.root&&job.roots.includes(tab.root))||
    (job.channel===designChannel&&!job.channel.active?.turn.control))
  const disk=loaded?.tab===tab?loaded:undefined
  const displayPath=plan?r.title+' / '+plan.source.path:tab.path
  const source=plan?.source??tab.original??(tab.root?disk?.source:doc?.source)
  const [revision,proposeRevision]=useState<{tab:EditorTab,text:string}>()
  const proposal=revision?.tab===tab?revision:undefined
  const text=plan?proposal?.text??source?.text:tab.draft??source?.text
  const dirty=!plan&&tab.draft!==undefined
  const comparing=diff===tab
  const planMode=plan?(planModes.get(tab)??(incompletePlan(text??'')?'edit':'preview')):undefined
  const visual=planMode?planMode!=='source':(markdown||html)&&!sourceTabs.has(tab)
  function switchPlanMode(mode:'preview'|'edit'|'source'){
    planModes.set(tab,mode)
    redraw(n=>n+1)
  }
  function switchMode(source:boolean){
    if(planMode){switchPlanMode(source?'source':'edit');return}
    if(source)sourceTabs.add(tab)
    else sourceTabs.delete(tab)
    redraw(n=>n+1)
  }
  useEffect(()=>showDiff(undefined),[tab])
  useEffect(()=>{
    if(!tab.root||plan)return
    let active=true
    setLoaded(previous=>previous?.tab===tab?previous:undefined)
    const read=reviewing?readPlan(r,tab.root,tab.path):readFile(tab.root,tab.path)
    read.then(source=>{
      if(!source){
        if(active)setLoaded({tab,error:tr('editor.noReport')})
        return
      }
      if(expectedBranch&&expectedBranch!==source.branch)throw Error('当前分支与需求不符。请切回 '+expectedBranch+' 后刷新项目。')
      if(active)setLoaded({tab,source})
    }).catch(error=>{if(active)setLoaded({tab,error:String(error)})})
    return ()=>{active=false}
  },[tab,tab.root,tab.path,project,expectedBranch,plan,reviewing,reviewing&&r.reviewReport])
  useEffect(()=>{
    if(jump?.tab!==tab||!source||appliedJump.current===jump)return
    showDiff(undefined)
    if(visual){switchMode(true);return}
    const frame=requestAnimationFrame(()=>{
      if(!code.current)return
      code.current.jump({line:jump.line-1,character:jump.character})
      appliedJump.current=jump
    })
    return ()=>cancelAnimationFrame(frame)
  },[jump,tab,!!source,visual])
  const revisionDialog=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    if(proposal)revisionDialog.current?.showModal()
  },[proposal])
  const upstream=doc?.task??(w.chat<0&&r&&!r.activeNode&&t?.kind==='开发'&&(!t.scopedProject||t.project===tab.name)?t:undefined)
  const impact=upstream&&(plan||dirty)&&r?affected(r,upstream):[]
  const accepted=impact.filter(done)
  const blocked=impact.some(x=>x!==upstream&&(x.draft||x.talk.active))
  const writable=!writing&&!(plan&&blocked)
  function updatePlan(value:string){
    if(!plan||!writable)return
    void savePlan(r,plan.task!,plan.source,value,edit).catch(error=>notify(String(error)))
  }
  function change(value:string){
    if(!source||!writable)return
    if(plan){
      if(value===source.text)return
      if(planMode==='edit')planModes.set(tab,'edit')
      if(accepted.length)proposeRevision({tab,text:value})
      else updatePlan(value)
      return
    }
    edit(()=>{
      if(value===source.text){
        delete tab.draft
        delete tab.original
      }else{
        tab.original??={...source,path:reviewing?source.path:tab.path}
        tab.draft=value
      }
    })
  }
  function save(confirmed=false){
    if(plan||!source||text===undefined||writing||(!folder&&!dirty))return
    if(!folder&&accepted.length&&!confirmed){revisionDialog.current?.showModal();return}
    if(blocked){
      notify('请先处理受影响任务的编辑或执行。')
      return
    }
    void exclusive(async()=>{
      if(folder){
        if(await exportSource(text))notify('已另存副本，原文件不变。')
        return
      }
      let captureError:string|undefined
      const owner=w.chat<0&&r&&!r.activeNode&&t?.kind==='开发'&&(!t.scopedProject||t.project===tab.name)?t:undefined
      let current:FileChange[]|undefined
      if(tab.root){
        await flush()
        await invoke('write_project',{root:tab.root,path:reviewing?source.path:tab.path,expected:source.text,head:source.head??'',text,branch:expectedBranch??source.branch})
        setLoaded({tab,source:{...source,text}})
        if(owner){
          try{current=(await snapshot(tab.root)).filter(file=>file.path===tab.path)}
          catch(error){captureError=tr('chat.quality.captureFailed',{error:String(error)})}
        }
      }else if(!doc||doc.source.text!==source.text){
        throw Error('工作区文件已更新，已保留当前草稿。')
      }
      const saved=edit(()=>{
        if(tab.root&&owner){
          if(current){
            const previous:FileChange={root:tab.root,path:tab.path,before:source.base,after:source.text,
              head:source.head??'',status:current[0]?.status==='added'?'added':'modified'}
            attributeChanges(r,owner,[previous],current)
          }else invalidate(r,owner)
        }
        if(!tab.root&&doc){
          if(doc.task)invalidate(r,doc.task)
          doc.source.text=text
        }
        delete tab.original
        delete tab.draft
      })
      if(saved){
        notify(['已保存 '+displayPath,captureError].filter(Boolean).join(' · '))
        if(tab.root)void loadProject(tab.root,true).catch(e=>notify('已保存，刷新项目失败 · '+String(e)))
      }
    })
  }
  useEffect(()=>{
    if(plan)return
    function shortcut(event:KeyboardEvent){
      if(!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='s'||document.querySelector('dialog[open]'))return
      event.preventDefault()
      save()
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  })
  const action=folder?'另存副本':'保存'
  return <section className="file-pane" role="tabpanel">
    {source&&(proposal||dirty&&!!accepted.length)&&<dialog ref={revisionDialog} aria-label="修订影响" onCancel={()=>proposeRevision(undefined)}>
      <b>修订影响 · {accepted.length} 项验收将失效</b>
      <div className="dialogBody">
        <Changes f={source} before={source.text} after={text}/>
        {impact.map(task=><p key={task.id}>{label(task)} · v{task.rev} · {task.phase}
          <br/><small>{[...new Set([...task.files,...task.changes??[]].map(f=>f.path))].join('、')}</small></p>)}
      </div>
      <div className="row"><button className="btn" onClick={()=>{revisionDialog.current?.close();proposeRevision(undefined)}}>取消</button>
        <button className="primary" onClick={()=>{
          revisionDialog.current?.close()
          if(proposal){proposeRevision(undefined);updatePlan(proposal.text)}
          else save(true)
        }}>确认修订</button></div>
    </dialog>}
    <div className="row file-toolbar">
      {canBack()&&<button title="返回跳转前的位置 (Alt + ←)" aria-label="返回跳转前的位置" onClick={back}><ArrowLeft/></button>}
      {canForward()&&<button title="前进 (Alt + →)" aria-label="前进" onClick={forward}><ArrowRight/></button>}
      <span title={(tab.root??tab.name)+' / '+tab.path}>{tab.name} / {displayPath}</span>
      {writing?<small className="blue">{writing.testing?tr('chat.editorTesting'):tr('chat.editorWriting',{agent:writing.agent})}</small>:plan&&blocked?<small>请先处理受影响任务的编辑或执行</small>:folder?<small>编辑副本</small>:dirty?<small className="blue">未保存</small>:null}
      {source&&!comparing&&planMode&&<div className="markdown-mode" role="group" aria-label={tr('editor.planMode')}>
        <button title={tr('editor.preview')} aria-label={tr('editor.preview')} aria-pressed={planMode==='preview'} onClick={()=>switchPlanMode('preview')}><Eye/></button>
        <button title={tr('editor.editPlan')} aria-label={tr('editor.editPlan')} aria-pressed={planMode==='edit'} onClick={()=>switchPlanMode('edit')}><SquarePen/></button>
        <button title={tr('editor.source')} aria-label={tr('editor.source')} aria-pressed={planMode==='source'} onClick={()=>switchPlanMode('source')}><CodeXml/></button>
      </div>}
      {source&&!comparing&&markdown&&!planMode&&<MarkdownMode source={!visual} onChange={switchMode}/>}
      {source&&!comparing&&html&&<>
        <button title={tr('editor.preview')} aria-label={tr('editor.preview')} aria-pressed={visual} onClick={()=>switchMode(false)}><Eye/></button>
        <button title={tr('editor.source')} aria-label={tr('editor.source')} aria-pressed={!visual} onClick={()=>switchMode(true)}><CodeXml/></button>
      </>}
      {html&&tab.root&&(!reviewing||source)&&<button title={tr('editor.browser')} aria-label={tr('editor.browser')}
        onClick={()=>openProjectHtml(tab.root!,disk?.source?.path??tab.path).catch(error=>notify(String(error)))}><ExternalLink/></button>}
      {source&&!comparing&&!markdown&&!visual&&<>
        <button title="转到定义 (F12 或 ⌘ / Ctrl + 单击)" aria-label="转到定义" onClick={()=>code.current?.definition()}><ListTree/></button>
        {!writing&&<button title="代码补全 (Ctrl + 空格)" aria-label="代码补全" onClick={()=>code.current?.complete()}><Braces/></button>}
      </>}
      <button title="查看差异" aria-label="查看差异" disabled={!source} aria-pressed={comparing} onClick={()=>showDiff(comparing?undefined:tab)}><FileDiff/></button>
      {!plan&&<button title={action+' (⌘ / Ctrl + S)'} aria-label={action} disabled={!source||!!writing||(!folder&&!dirty)} onClick={()=>save()}><Save/></button>}
    </div>
    <div className="content">
      {!source?<p className="muted" role="status">{disk?.error||'正在读取文件…'}</p>:
        comparing?<Changes f={source} before={dirty?source.text:source.base} after={text}/>:
        visual&&html?<HtmlPreview key={reviewing?'review':'html'} title={tr('editor.preview')} text={text!} openLine={reviewing?openPreviewLine:undefined}/>:
        planMode==='preview'?<PlanPreview text={text!} projects={scope} openLine={openPreviewLine}/>:
        visual?<MarkdownEditor scope={tab} path={tab.path} text={text!} writable={writable} onChange={change} focusEmpty editorTheme={editorTheme}/>:
        <CodeEditor ref={code} root={tab.root} path={tab.path} scope={tab} notify={notify} onBack={back} onForward={forward}
          canBack={canBack} canForward={canForward}
          onDefinition={navigate} settings={{...w.settings,editorTheme}} text={text!} writable={writable} onChange={change}/>}
    </div>
  </section>
}

export function Editor({editorTheme}:{editorTheme:EditorTheme}){
  const {w,workspaceName,r,editor,documentPath,openDocument,edit,scope,connect,modal}=useApp()
  const [reveal,locate]=useState(0)
  const [batch,confirm]=useState<EditorTab[]>([])
  const pending=batch[0]
  const dialog=useRef<HTMLDialogElement>(null)
  const home=w.chat<0&&!r
  const historyTree=w.chat<0&&r?requestChangeTree(r):undefined
  useEffect(()=>{if(pending)dialog.current?.showModal()},[pending])
  function close(...tabs:EditorTab[]){
    const dirty=tabs.filter(tab=>tab.draft!==undefined&&pending!==tab)
    if(dirty.length!==tabs.length)edit(()=>{
      for(const tab of tabs)if(!dirty.includes(tab))closeDocument(editor,tab)
    })
    confirm(dirty)
  }
  return <section className="work" aria-label="工作区">
    <FileTree historyTree={historyTree} reveal={reveal} key={w.chat>=0?'chat'+w.chat:'request'+w.active}/>
    {documentPath?<><EditorTabs close={close} reveal={tab=>{openDocument(tab);locate(n=>n+1)}}/>
      {documentPath.diff==='request'?<TaskFilePreview key={JSON.stringify([r.id,documentPath.root,documentPath.path])}
        history={requestFileHistory(historyTree??[],documentPath.root,documentPath.path)}/>:documentPath.diff?<GitDiff doc={documentPath} key={JSON.stringify([documentPath.root,documentPath.path])}/>:<FileContent tab={documentPath} editorTheme={editorTheme}/>}</>:
    <div className="workspace-start">
      <FolderOpen aria-hidden="true"/>
      <h1>{scope[0]?.name??(home?workspaceName:'尚未打开文件')}</h1>
      <p>{scope.length?'从项目文件树选择文件，或双击 Shift 搜索。':home?'添加本地项目以浏览和编辑文件。':w.chat>=0?'在左侧会话旁关联项目。':'右键点击左侧需求，在「工作空间配置」中关联项目。'}</p>
      {home&&<button className="primary" onClick={()=>scope.length?modal('newRequest'):connect()}>{scope.length?'创建第一个需求':'选择目录'}</button>}
    </div>}
    {pending&&<dialog ref={dialog} aria-label="未保存的修改" onCancel={()=>confirm([])}>
      <h2>放弃未保存的修改？</h2><p>{pending.path}</p>
      <div className="row bottom">
        <button className="btn" onClick={()=>confirm([])}>继续编辑</button>
        <button onClick={()=>close(...batch)}>放弃并关闭</button>
      </div>
    </dialog>}
  </section>
}
