import {useLayoutEffect,useRef,useState} from 'react'
import {Editor} from '@tiptap/core'
import {CodeXml,SquarePen} from 'lucide-react'
import type {EditorTheme} from '../domain/editorThemes.ts'
import {MarkdownToolbar} from './MarkdownToolbar'
import {MarkdownInsert} from './MarkdownInsert'
import {MarkdownFind,clearFindHighlights,findHighlight,type FindRequest} from './MarkdownFind'
import {pasteMarkdown} from './markdownPaste'
import {extensions,markdownWriter,parseMarkdown} from './markdownDocument'
import './editor-theme.css'
import './markdown-editor.css'

export const isMarkdown=(path:string)=>/\.(md|markdown)$/i.test(path)

export function MarkdownMode({source,onChange}:{source:boolean,onChange:(source:boolean)=>void}){
  return <div className="markdown-mode" role="group" aria-label="Markdown 编辑模式">
    <button type="button" title="所见即所得" aria-label="所见即所得" aria-pressed={!source} onClick={()=>onChange(false)}><SquarePen aria-hidden="true"/></button>
    <button type="button" title="源码" aria-label="源码" aria-pressed={source} onClick={()=>onChange(true)}><CodeXml aria-hidden="true"/></button>
  </div>
}

type Props={scope:object,path:string,text:string,writable:boolean,onChange:(text:string)=>void,focusEmpty?:boolean,editorTheme?:EditorTheme}
function createDocument({text,path,writable}:Props){
  const editor:Editor=new Editor({
    element:null,extensions:[...extensions,findHighlight],content:parseMarkdown(text),editable:writable,
    editorProps:{
      attributes:{class:'markdown-body',role:'textbox','aria-label':path,'aria-multiline':'true',
        'aria-readonly':String(!writable),spellcheck:'false',tabindex:'0'},
      handlePaste:(_,event)=>pasteMarkdown(editor,event)
    }
  })
  return {editor,text,path,writable,write:markdownWriter(text,editor.state.doc),scroll:0}
}

type MarkdownDocument=ReturnType<typeof createDocument>
const documents=new WeakMap<object,MarkdownDocument>()

export function MarkdownEditor(props:Props){
  const {scope,path,text,writable,focusEmpty,editorTheme}=props
  const host=useRef<HTMLDivElement>(null)
  const [active,setActive]=useState<MarkdownDocument>()
  const [search,find]=useState<FindRequest & {owner:Editor}>()
  function openFind(replace=false){
    if(!active)return
    const {doc,selection}=active.editor.state
    const {from,to}=selection
    find({owner:active.editor,query:to-from<=120?doc.textBetween(from,to,' '):'',replace})
  }
  const change=useRef(props.onChange)
  useLayoutEffect(()=>{change.current=props.onChange})
  useLayoutEffect(()=>{
    const saved=documents.get(scope)
    if(saved?.path===path&&saved.text===text&&saved.writable===writable){
      setActive(saved)
    }else{
      const next=createDocument(props)
      documents.set(scope,next)
      setActive(next)
    }
  },[scope,path,text,writable])
  useLayoutEffect(()=>{
    if(!active)return
    find(undefined)
    const container=host.current!,{editor}=active
    const update=()=>{
      if(!active.writable)return
      const value=active.write(editor.state.doc)
      if(value===active.text)return
      active.text=value
      change.current(value)
    }
    editor.mount(container)
    editor.on('update',update)
    container.scrollTop=active.scroll
    if(focusEmpty&&active.writable&&!active.text)editor.view.focus()
    if(active.writable&&editor.state.selection.from===1){
      let start=0
      editor.state.doc.descendants((node,pos)=>{
        if(!start&&node.isText&&node.text?.trim()==='待补充')start=pos+node.text.indexOf('待补充')
      })
      if(start)editor.chain().setTextSelection({from:start,to:start+3}).focus().run()
    }
    return ()=>{
      active.scroll=container.scrollTop
      editor.off('update',update)
      // The cached editor keeps plugin state across unmounts.
      clearFindHighlights(editor)
      editor.unmount()
    }
  },[active,focusEmpty])
  return <div className="markdown-editor" data-editor-theme={editorTheme} onKeyDownCapture={event=>{
    if(event.nativeEvent.isComposing||!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey)return
    const key=event.key.toLowerCase()
    if(key!=='f'&&!(key==='h'&&event.ctrlKey&&writable))return
    event.preventDefault()
    openFind(key==='h')
  }}>
    {active?.writable&&<MarkdownToolbar key={active.editor.instanceId} editor={active.editor} onFind={()=>openFind()}/>}
    {search&&search.owner===active?.editor&&<MarkdownFind editor={search.owner} request={search} close={()=>find(undefined)}/>}
    <div className="markdown-scroll" ref={host}/>
    {active?.writable&&<MarkdownInsert key={'insert-'+active.editor.instanceId} editor={active.editor}/>}
  </div>
}
