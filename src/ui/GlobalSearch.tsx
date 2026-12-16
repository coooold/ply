import {useLayoutEffect,useMemo,useRef,useState,type KeyboardEvent} from 'react'
import {Box,Braces,CaseSensitive,FileCode2,Inbox,ListChecks,ListTree,MessageSquare,PanelsTopLeft,Search,Settings2,TextSearch,WholeWord,X} from 'lucide-react'
import {categories,fileKey,projectKey,type Category,type Hit,type SearchQuery} from '../domain/search'
import {canOpenFlowNode,get,latestOpenFlowNode,thread} from '../domain/workflow'
import {selectNode} from '../domain/requestFlow'
import {canOpenTaskSession,openTaskSession} from '../domain/sessionEditor'
import {useApp} from './context'
import {useSearch} from './useSearch'
import './global-search.css'

const placeholders:Record<Category,string>={
  全部:'搜索文件、符号、需求、任务和视图',文件:'输入文件名或路径，可在末尾加 :行:列',
  类与类型:'搜索类、接口、枚举和类型',符号:'搜索函数、字段或类名.方法名',
  文本:'在文件中搜索文本',需求与会话:'搜索需求、任务、历史消息和审查评论',操作:'搜索操作、设置和视图'
}
const pageSize=100
const initial:SearchQuery={value:'',category:'全部',scope:'',limit:pageSize}

function identity(h:Hit){
  return JSON.stringify([h.kind,h.title,h.document&&fileKey(h.document),h.line,h.character,h.index,h.id,h.chat,h.node,h.message,h.comment])
}

function Icon({hit}:{hit:Hit}){
  if(hit.document){
    if(hit.kind==='文本')return <TextSearch/>
    if(hit.detail)return <FileCode2 className="blue"/>
    if(['函数','方法','构造方法','远程过程'].includes(hit.kind))return <Braces className="purple"/>
    return <Box className="green"/>
  }
  if(hit.chat!==undefined||hit.message!==undefined||hit.comment!==undefined)return <MessageSquare/>
  if(hit.index!==undefined)return <ListChecks/>
  if(hit.settings)return <Settings2/>
  return hit.panel==='收件箱'?<Inbox/>:<PanelsTopLeft/>
}

function highlight({ranges,title}:Hit){
  if(!ranges?.length)return title
  const parts=[]
  let offset=0
  for(const [from,to] of ranges){
    parts.push(title.slice(offset,from),<mark key={from}>{title.slice(from,to)}</mark>)
    offset=to
  }
  return [...parts,title.slice(offset)]
}

export function GlobalSearch(){
  const {w,r,modal,edit,openDocument,showChanges,setHistoryJump}=useApp()
  const [options,setOptions]=useState(initial)
  const [selected,select]=useState('')
  const {category,value,scope,caseSensitive,wholeWord}=options
  const {hits,total,busy,files,failed,incomplete}=useSearch(options)
  const dialog=useRef<HTMLDialogElement>(null)
  const input=useRef<HTMLInputElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const lastShift=useRef(-1000)
  const pendingEnter=useRef<SearchQuery|null>(null)
  const current=files.find(f=>f.current)
  const projects=useMemo(()=>new Map(files.map(f=>[projectKey(f.document),f.document.name])),[files])
  const cursor=selected?Math.max(0,hits.findIndex(h=>identity(h)===selected)):0
  const fileScope=category!=='需求与会话'&&category!=='操作'
  const close=()=>modal(null)
  useLayoutEffect(()=>{
    const d=dialog.current!
    d.showModal()
    input.current?.focus()
    return ()=>d.close()
  },[])
  useLayoutEffect(()=>{
    list.current?.querySelector('.active')?.scrollIntoView({block:'nearest'})
  },[cursor,selected])
  useLayoutEffect(()=>{
    if(!busy&&pendingEnter.current===options){
      pendingEnter.current=null
      jump(hits[0])
    }
  },[options,hits,busy])
  function change(next:Partial<SearchQuery>){
    pendingEnter.current=null
    setOptions({...options,...next,limit:pageSize})
    select('')
    if(list.current)list.current.scrollTop=0
    input.current?.focus()
  }
  function tab(next:Category){
    change({category:next,scope:next==='操作'||next==='需求与会话'?'':scope})
  }
  function unavailable(h:Hit){
    if(h.index===undefined)return false
    const request=w.requests[h.index]
    if(h.node&&request)return !canOpenFlowNode(request,h.node)
    const task=request?.tasks.find(t=>t.id===h.id)
    return !!(task&&!canOpenTaskSession(request,task))
  }
  function jump(h?:Hit){
    if(!h||unavailable(h))return
    if(h.document){openDocument(h.document,h.line,h.character);return}
    if(h.settings){modal(h.settings);return}
    if(h.action==='newRequest'){modal('newRequest');return}
    const req=h.index===undefined?undefined:w.requests[h.index]
    const task=h.id===undefined||!req?undefined:get(req,h.id)
    const channel=h.chat!==undefined?w.chats[h.chat]:h.node?req?.flow?.sessions[h.node]:task?.talk
    if(edit(()=>{
      if(h.panel){
        w.panel=h.panel
        if(h.panel==='收件箱')w.hideInbox=false
        else if(h.panel==='需求与任务'&&r)r.folded=false
        const selector=h.panel==='项目文件'?'.ide-file-tree button':h.panel==='收件箱'?'#workspace-inbox-toggle':'.sidebar-request .req'
        requestAnimationFrame(()=>document.querySelector<HTMLElement>(selector)?.focus())
      }
      if(h.action==='newChat'){
        w.chats.unshift({...thread(w.settings.chat),title:'新会话',untitled:true})
        w.chat=0;w.hideChats=false
      }
      if(h.chat!==undefined){w.chat=h.chat;w.panel='需求与任务';w.hideChats=false}
      if(h.index!==undefined){
        w.panel='需求与任务'
        if(h.node)selectNode(w,req!,h.node)
        else if(task)openTaskSession(w,h.index,task)
        else {
          const selected=req!.tasks.find(task=>task.id===req!.selected)
          if(req!.activeNode&&canOpenFlowNode(req!,req!.activeNode))selectNode(w,req!,req!.activeNode)
          else if(!selected||!openTaskSession(w,h.index,selected)){
            const previous=latestOpenFlowNode(req!)
            if(previous)selectNode(w,req!,previous.id)
          }
        }
      }
    })){
      if(h.message!==undefined&&channel){
        showChanges()
        setHistoryJump({channel,message:h.message})
      }
      if(h.comment!==undefined&&task){
        setHistoryJump({task,comment:h.comment})
        showChanges(task)
      }
      close()
    }
  }
  function more(){
    setOptions({...options,limit:options.limit+pageSize})
    input.current?.focus()
  }
  function keydown(e:KeyboardEvent<HTMLInputElement>){
    if(e.nativeEvent.isComposing)return
    if(e.key==='Shift'&&!e.repeat&&!e.altKey&&!e.ctrlKey&&!e.metaKey){
      if(e.timeStamp-lastShift.current<420&&current&&fileScope){
        lastShift.current=-1000
        change({scope:scope==='current'?'':'current'})
      }else lastShift.current=e.timeStamp
      return
    }
    lastShift.current=-1000
    if(e.key==='Tab'&&!e.ctrlKey&&!e.metaKey){
      e.preventDefault()
      tab(categories[(categories.indexOf(category)+categories.length+(e.shiftKey?-1:1))%categories.length])
    }else if(e.key==='Enter'){
      e.preventDefault()
      if(!hits.length&&busy)pendingEnter.current=options
      else jump(hits[cursor])
    }else if(e.altKey&&e.code==='KeyS'){
      e.preventDefault()
      dialog.current?.querySelector('select')?.focus()
    }else if(hits.length&&['ArrowDown','ArrowUp','PageDown','PageUp'].includes(e.key)){
      e.preventDefault()
      const down=e.key.endsWith('Down')
      const step=e.key.startsWith('Page')?Math.max(1,Math.floor((list.current?.clientHeight??300)/31)-1):1
      const edge=down?hits.length-1:0
      if(cursor===edge&&down&&total>hits.length){more();return}
      const next=e.ctrlKey||e.metaKey?edge:cursor===edge?hits.length-1-edge:
        Math.min(hits.length-1,Math.max(0,cursor+(down?step:-step)))
      select(identity(hits[next]))
    }
  }
  const status=failed?'部分项目读取失败':incomplete?'项目文件列表不完整':busy?'正在搜索…':total+' 项结果'
  return <dialog className="global-search" ref={dialog} aria-label="全局搜索" onCancel={close}
    onPointerDown={e=>{
      if(e.target!==dialog.current)return
      const rect=e.currentTarget.getBoundingClientRect()
      if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)close()
    }}>
    <div className="search-bar row">
      <div role="tablist" aria-label="搜索类别">{categories.map(name=>
        <button key={name} role="tab" aria-selected={name===category} tabIndex={-1} onClick={()=>tab(name)}>{name}</button>)}</div>
      {fileScope&&files.length>0&&<select aria-label="搜索范围" title="搜索范围 (Alt + S)" value={scope} onChange={e=>change({scope:e.target.value})}>
        <option value="">当前工作区</option>
        {current&&<option value="current">当前文件</option>}
        {[...projects].map(([key,name])=><option key={key} value={key}>{name}</option>)}
      </select>}
      <button aria-label="关闭" title="关闭 (Esc)" onClick={close}><X/></button>
    </div>
    <div className="search-field row">
      <Search aria-hidden="true"/>
      <input ref={input} role="combobox" aria-label="全局搜索" aria-controls="search-results" aria-expanded="true"
        aria-activedescendant={hits.length?'search-hit-'+cursor:undefined} aria-autocomplete="list"
        placeholder={placeholders[category]} value={value} spellCheck={false} autoComplete="off"
        onChange={e=>change({value:e.target.value})} onKeyDown={keydown}/>
      {category==='文本'&&<>
        <button aria-label="区分大小写" title="区分大小写" aria-pressed={!!caseSensitive} onClick={()=>change({caseSensitive:!caseSensitive})}><CaseSensitive/></button>
        <button aria-label="全字匹配" title="全字匹配" aria-pressed={!!wholeWord} onClick={()=>change({wholeWord:!wholeWord})}><WholeWord/></button>
      </>}
      {current&&fileScope&&<button title="当前文件结构" aria-label="当前文件结构" aria-pressed={category==='符号'&&scope==='current'}
        onClick={()=>change({category:'符号',scope:category==='符号'&&scope==='current'?'':'current'})}><ListTree/></button>}
      {value&&<button title="清空搜索" aria-label="清空搜索" onClick={()=>change({value:''})}><X/></button>}
    </div>
    <div className="hits" ref={list} role="listbox" id="search-results" aria-label="搜索结果">
      {hits.map((h,i)=>{
        const detail=h.detail??(h.document?h.document.name+' · '+h.document.path:'')
        const position=h.line?h.line+':'+((h.character??0)+1):''
        return <button role="option" aria-selected={i===cursor} aria-disabled={unavailable(h)||undefined} id={'search-hit-'+i} className={'hit'+(i===cursor?' active':'')}
          key={identity(h)} tabIndex={-1} title={[h.title,detail,position].filter(Boolean).join(' · ')} onClick={()=>jump(h)}>
          <Icon hit={h}/><small>{h.kind}</small><span className="search-title">{highlight(h)}</span>
          {detail&&<span className="search-detail">{detail}</span>}{position&&<span className="search-pos">{position}</span>}
        </button>
      })}
      {!hits.length&&<div className="search-empty">{busy?'正在搜索…':category==='文本'&&!value.trim()?'输入要查找的文本':'没有匹配项'}</div>}
      {total>hits.length&&<button className="search-more" onClick={more}>显示更多结果</button>}
    </div>
    <div className="search-foot row">
      <span role="status" className={failed||incomplete?'amber':''}>{status}</span>
      <span><kbd>Tab</kbd> 切换类别</span><span><kbd>↑ ↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span>
    </div>
  </dialog>
}
