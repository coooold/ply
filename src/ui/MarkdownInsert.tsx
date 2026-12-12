import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react'
import type {ChainedCommands,Editor} from '@tiptap/core'
import {CodeXml,Heading1,Heading2,Heading3,List,ListChecks,ListOrdered,Minus,Quote,Table2,Workflow,type LucideIcon} from 'lucide-react'
import {insertMermaid} from './markdownDiagrams'

type Item={name:string,icon:LucideIcon,alias:string,hint:string,run?:(chain:ChainedCommands)=>ChainedCommands}
const items:Item[]=[
  {name:'一级标题',icon:Heading1,alias:'h1 heading1 标题1',hint:'#',run:c=>c.setHeading({level:1})},
  {name:'二级标题',icon:Heading2,alias:'h2 heading2 标题2',hint:'##',run:c=>c.setHeading({level:2})},
  {name:'三级标题',icon:Heading3,alias:'h3 heading3 标题3',hint:'###',run:c=>c.setHeading({level:3})},
  {name:'任务列表',icon:ListChecks,alias:'todo checklist task 待办',hint:'[ ]',run:c=>c.toggleTaskList()},
  {name:'无序列表',icon:List,alias:'bullet list',hint:'-',run:c=>c.toggleBulletList()},
  {name:'有序列表',icon:ListOrdered,alias:'ordered list',hint:'1.',run:c=>c.toggleOrderedList()},
  {name:'表格',icon:Table2,alias:'table biaoge',hint:'/table',run:c=>c.insertTable({rows:3,cols:3,withHeaderRow:true})},
  {name:'Mermaid 图表',icon:Workflow,alias:'mermaid diagram 流程图',hint:'/mermaid'},
  {name:'代码块',icon:CodeXml,alias:'code',hint:'\x60\x60\x60',run:c=>c.setCodeBlock()},
  {name:'引用',icon:Quote,alias:'quote',hint:'>',run:c=>c.setBlockquote()},
  {name:'分隔线',icon:Minus,alias:'hr divider',hint:'---',run:c=>c.setHorizontalRule()}
]
function suggestion(editor:Editor){
  const {empty,$from}=editor.state.selection
  if(!empty||$from.depth!==1||$from.parent.type.name!=='paragraph'||$from.parentOffset!==$from.parent.content.size)return
  const match=/^[/／]([^\s/／]*)$/.exec($from.parent.textContent)
  if(!match)return
  const query=match[1].toLowerCase()
  const choices=items.filter(item=>(item.name+' '+item.alias).toLowerCase().includes(query))
  if(!choices.length)return
  return {choices,index:0,range:{from:$from.start(),to:$from.pos}}
}

type Suggestion=NonNullable<ReturnType<typeof suggestion>>

export function MarkdownInsert({editor}:{editor:Editor}){
  const id=useId()
  const [menu,setMenu]=useState<Suggestion>()
  const popup=useRef<HTMLDivElement>(null)
  function apply(item:Item,range:Suggestion['range']){
    setMenu(undefined)
    if(item.run)item.run(editor.chain().deleteRange(range)).focus().run()
    else insertMermaid(editor,range)
  }
  useEffect(()=>{
    const dom=editor.view.dom
    const update=()=>setMenu(editor.isFocused?suggestion(editor):undefined)
    const dismiss=()=>setMenu(undefined)
    editor.on('update',update).on('blur',dismiss)
    dom.addEventListener('pointerdown',dismiss)
    return ()=>{
      editor.off('update',update).off('blur',dismiss)
      dom.removeEventListener('pointerdown',dismiss)
    }
  },[editor])
  useLayoutEffect(()=>{
    if(!menu)return
    const {choices,index,range}=menu
    const {view}=editor,dom=view.dom,el=popup.current!
    function keydown(event:KeyboardEvent){
      if(event.isComposing||event.keyCode===229||event.metaKey||event.ctrlKey||event.altKey)return
      const {key}=event
      if(key==='ArrowDown'||key==='ArrowUp'){
        setMenu({choices,range,index:(index+(key==='ArrowDown'?1:-1)+choices.length)%choices.length})
      }else if(key==='Enter'||key==='Tab')apply(choices[index],range)
      else if(key==='Escape')setMenu(undefined)
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    function position(){
      const cursor=view.coordsAtPos(range.from)
      const pane=dom.parentElement!.getBoundingClientRect()
      if(cursor.bottom<pane.top||cursor.top>pane.bottom){setMenu(undefined);return}
      const bounds=dom.closest('dialog')?.getBoundingClientRect()
      const top=bounds?.top??0,bottom=bounds?.bottom??innerHeight
      const below=bottom-cursor.bottom-12,above=cursor.top-top-12
      const up=below<Math.min(el.scrollHeight,284)&&above>below
      el.style.maxHeight=Math.min(284,up?above:below)+'px'
      el.style.left=Math.max(pane.left+4,Math.min(cursor.left,pane.right-el.offsetWidth-4))+'px'
      el.style.top=(up?cursor.top-6-el.offsetHeight:cursor.bottom+6)+'px'
    }
    const moved=()=>{if(editor.state.selection.from!==range.to)setMenu(undefined)}
    position()
    el.children[index].scrollIntoView({block:'nearest'})
    dom.setAttribute('aria-controls',id)
    dom.setAttribute('aria-activedescendant',id+'-'+index)
    dom.addEventListener('keydown',keydown,true)
    editor.on('selectionUpdate',moved)
    window.addEventListener('resize',position)
    window.addEventListener('scroll',position,true)
    return ()=>{
      dom.removeAttribute('aria-controls')
      dom.removeAttribute('aria-activedescendant')
      dom.removeEventListener('keydown',keydown,true)
      editor.off('selectionUpdate',moved)
      window.removeEventListener('resize',position)
      window.removeEventListener('scroll',position,true)
    }
  },[menu,editor,id])
  if(!menu)return null
  return <div className="md-insert" ref={popup} id={id} role="listbox" aria-label="插入内容">
    {menu.choices.map(({name,icon:Icon,hint},index)=>
      <button type="button" role="option" key={name} id={id+'-'+index} tabIndex={-1}
        aria-selected={index===menu.index} aria-label={name} onMouseDown={e=>e.preventDefault()}
        onClick={()=>apply(menu.choices[index],menu.range)}>
        <Icon aria-hidden="true"/>{name}<kbd>{hint}</kbd>
      </button>)}
  </div>
}
