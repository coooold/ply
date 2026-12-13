import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {Extension,type Editor} from '@tiptap/core'
import {Plugin,PluginKey} from '@tiptap/pm/state'
import {Decoration,DecorationSet} from '@tiptap/pm/view'
import type {Node} from '@tiptap/pm/model'
import {closeHistory} from '@tiptap/pm/history'
import {ChevronUp,ChevronDown,ChevronRight,X} from 'lucide-react'

type Match={from:number,to:number}
const marks=new PluginKey<DecorationSet>('markdownFind')
export const findHighlight=Extension.create({
  name:'markdownFind',
  addProseMirrorPlugins(){
    return [new Plugin({
      key:marks,
      state:{
        init:()=>DecorationSet.empty,
        apply:(tr,previous)=>tr.getMeta(marks)??(tr.docChanged?previous.map(tr.mapping,tr.doc):previous)
      },
      props:{decorations:state=>marks.getState(state)}
    })]
  }
})

function matches(doc:Node,query:string){
  const all:Match[]=[]
  if(!query)return all
  const pattern=new RegExp(query.replace(/[.*+?^{}$()|[\]\\]/g,'\\$&'),'gi')
  doc.descendants((node,pos)=>{
    if(!node.isTextblock)return
    // Adjacent marks are searchable as one run. Atoms still occupy one position.
    const text=node.textBetween(0,node.content.size,'','\ufffc')
    for(const match of text.matchAll(pattern)){
      const from=pos+1+match.index
      all.push({from,to:from+match[0].length})
    }
    return false
  })
  return all
}

export function clearFindHighlights(editor:Editor){
  if(!editor.isDestroyed&&marks.getState(editor.state)?.find().length){
    editor.view.dispatch(editor.state.tr.setMeta(marks,DecorationSet.empty))
  }
}

export type FindRequest={query:string,replace:boolean}
export function MarkdownFind({editor,request,close}:{editor:Editor,request:FindRequest,close:()=>void}){
  const input=useRef<HTMLInputElement>(null)
  const [query,setQuery]=useState(request.query)
  const [expanded,expand]=useState(request.replace)
  const [replacement,setReplacement]=useState('')
  const [found,setFound]=useState<{all:Match[],index:number}>({all:[],index:0})
  const {all,index}=found
  const current=all[index]
  useLayoutEffect(()=>{
    if(request.query)setQuery(request.query)
    if(request.replace)expand(true)
    input.current?.focus()
    input.current?.select()
  },[request])
  useEffect(()=>{
    function refresh(){
      const {selection,doc}=editor.state
      const all=matches(doc,query)
      const index=all.findIndex(item=>item.from>=selection.from)
      setFound({all,index:Math.max(0,index)})
    }
    refresh()
    editor.on('update',refresh)
    return ()=>{editor.off('update',refresh)}
  },[editor,query])
  useLayoutEffect(()=>{
    const {view,state}=editor
    const ranges=all.map(({from,to},i)=>Decoration.inline(from,to,{class:i===index?'md-match md-match-current':'md-match'}))
    view.dispatch(state.tr.setMeta(marks,DecorationSet.create(state.doc,ranges)))
    const el=view.dom.querySelector('.md-match-current')
    el?.closest('.ply-mermaid')?.dispatchEvent(new Event('reveal-source'))
    el?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[editor,all,index])
  useLayoutEffect(()=>()=>clearFindHighlights(editor),[editor])
  function step(direction:number){
    if(all.length)setFound({all,index:(index+direction+all.length)%all.length})
  }
  function done(){
    if(current)editor.commands.setTextSelection(current)
    editor.view.focus()
    close()
  }
  function replace(every:boolean){
    if(!current||!editor.isEditable)return
    const tr=closeHistory(editor.state.tr)
    const list=every?all:[current]
    for(const {from,to} of list.slice().reverse())tr.insertText(replacement,from,to)
    editor.view.dispatch(tr)
    if(!every){
      const next=matches(editor.state.doc,query)
      const after=next.findIndex(m=>m.from>=current.from+replacement.length)
      setFound({all:next,index:Math.max(after,0)})
    }
    input.current?.focus()
  }
  return <div className="md-find" role="search" aria-label="文档查找" onKeyDown={event=>{
    if(event.nativeEvent.isComposing||event.keyCode===229)return
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();done()}
    if(event.key==='Enter'&&event.target instanceof HTMLInputElement){
      event.preventDefault()
      if(event.target===input.current)step(event.shiftKey?-1:1)
      else replace(false)
    }
  }}>
    <div>
      {editor.isEditable&&<button type="button" title="展开替换" aria-label="展开替换" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
        {expanded?<ChevronDown/>:<ChevronRight/>}
      </button>}
      <input ref={input} aria-label="查找正文" placeholder="查找" value={query} onChange={e=>setQuery(e.target.value)}/>
      <small aria-live="polite">{!query?'':current?(index+1)+'/'+all.length:'无匹配'}</small>
      <button type="button" title="上一处 (Shift + Enter)" aria-label="上一处" disabled={!current} onClick={()=>step(-1)}><ChevronUp/></button>
      <button type="button" title="下一处 (Enter)" aria-label="下一处" disabled={!current} onClick={()=>step(1)}><ChevronDown/></button>
      <button type="button" title="关闭查找 (Esc)" aria-label="关闭查找" onClick={done}><X/></button>
    </div>
    {editor.isEditable&&expanded&&<div>
      <input aria-label="替换为" placeholder="替换为" value={replacement} onChange={e=>setReplacement(e.target.value)}/>
      <button type="button" disabled={!current} onClick={()=>replace(false)}>替换</button>
      <button type="button" disabled={!current} onClick={()=>replace(true)}>全部替换</button>
    </div>}
  </div>
}
