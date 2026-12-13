import {useEffect,useLayoutEffect,useReducer,useRef,useState} from 'react'
import {getMarkRange,type ChainedCommands,type Editor} from '@tiptap/core'
import {Table,TableCell,TableHeader,TableKit} from '@tiptap/extension-table'
import {Plugin} from '@tiptap/pm/state'
import {isInTable,selectedRect} from '@tiptap/pm/tables'
import {AlignCenter,AlignLeft,AlignRight,Bold,Code,CodeXml,Columns2,Ellipsis,Italic,Link2,List,ListOrdered,ListTodo,Minus,Plus,Quote,Redo2,Rows2,
  Search,Strikethrough,Table2,Trash2,Undo2,Unlink2,Workflow,type LucideIcon} from 'lucide-react'
import {insertMermaid} from './markdownDiagrams'
import './markdown-toolbar.css'

const table = Table.extend({
  addProseMirrorPlugins(){
    return [...(this.parent?.()??[]),new Plugin({
      appendTransaction(transactions,oldState,state){
        if(!transactions.some(transaction=>transaction.docChanged))return null
        const {table,tableHeader,tableCell}=state.schema.nodes
        const tr=state.tr
        // Markdown uses the first row as the header and stores alignment per column.
        state.doc.descendants((node,tablePos)=>{
          if(node.type!==table)return !node.isTextblock
          if(tablePos<oldState.doc.content.size&&oldState.doc.nodeAt(tablePos)===node)return false
          const header=node.firstChild!
          node.forEach((row,rowOffset,rowIndex)=>{
            row.forEach((cell,cellOffset,column)=>{
              const type=rowIndex===0?tableHeader:tableCell
              const align=header.maybeChild(column)?.attrs.align??null
              if(cell.type!==type||align!==cell.attrs.align){
                tr.setNodeMarkup(tablePos+rowOffset+cellOffset+2,type,{...cell.attrs,align})
              }
            })
          })
          return false
        })
        return tr.docChanged?tr:null
      }
    })]
  }
}).configure({renderWrapper:true,cellMinWidth:68})

export const markdownTable=TableKit.extend({
  addExtensions(){
    return [...(this.parent?.()??[]),table,TableCell.extend({content:'paragraph+'}),TableHeader.extend({content:'paragraph+'})]
  }
}).configure({table:false,tableCell:false,tableHeader:false})

type Tool={
  label:string
  icon:LucideIcon
  minWidth?:number
  mark?:string
  shortcut?:string
  modifier?:'add'|'remove'
  run:(chain:ChainedCommands)=>ChainedCommands
}
const marks:Tool[]=[
  {label:'加粗',icon:Bold,mark:'bold',shortcut:'B',run:chain=>chain.toggleBold()},
  {label:'斜体',icon:Italic,mark:'italic',shortcut:'I',run:chain=>chain.toggleItalic()},
  {label:'删除线',icon:Strikethrough,mark:'strike',minWidth:305,run:chain=>chain.toggleStrike()},
  {label:'行内代码',icon:Code,mark:'code',minWidth:346,run:chain=>chain.toggleCode()}
]
const blocks:Tool[]=[
  {label:'无序列表',icon:List,mark:'bulletList',minWidth:260,run:chain=>chain.toggleBulletList()},
  {label:'有序列表',icon:ListOrdered,mark:'orderedList',minWidth:290,run:chain=>chain.toggleOrderedList()},
  {label:'任务列表',icon:ListTodo,mark:'taskList',minWidth:372,run:chain=>chain.toggleTaskList()},
  {label:'引用',icon:Quote,mark:'blockquote',minWidth:400,run:chain=>chain.toggleBlockquote()},
  {label:'代码块',icon:CodeXml,mark:'codeBlock',minWidth:505,run:chain=>chain.toggleCodeBlock()},
  {label:'分隔线',icon:Minus,minWidth:525,run:chain=>chain.setHorizontalRule()}
]
const tableActions:Tool[]=[
  {label:'添加行',icon:Rows2,modifier:'add',run:chain=>chain.addRowAfter()},
  {label:'删除行',icon:Rows2,modifier:'remove',minWidth:166,run:chain=>chain.deleteRow()},
  {label:'添加列',icon:Columns2,modifier:'add',run:chain=>chain.addColumnAfter()},
  {label:'删除列',icon:Columns2,modifier:'remove',minWidth:166,run:chain=>chain.deleteColumn()},
  {label:'删除表格',icon:Trash2,minWidth:166,run:chain=>chain.deleteTable()}
]
const alignments=[
  {label:'整列左对齐',icon:AlignLeft,align:'left'},
  {label:'整列居中',icon:AlignCenter,align:'center'},
  {label:'整列右对齐',icon:AlignRight,align:'right'}
]
const levels=[1,2,3,4,5,6] as const
const apple=/Mac|iPhone|iPad/.test(navigator.platform)

type Action=Pick<Tool,'label'|'icon'|'minWidth'|'shortcut'|'modifier'>&{
  active?:boolean
  disabled?:boolean
  run:()=>void
}

function ToolButton({action,showLabel=false,expanded}:{
  action:Action
  showLabel?:boolean
  expanded?:boolean
}){
  const {label,icon:Icon,active,disabled,shortcut,modifier,run}=action
  const Modifier=modifier==='add'?Plus:Minus
  const title=shortcut?`${label}（${apple?'⌘':'Ctrl+'}${shortcut}）`:label
  return <button type="button" title={title} aria-label={label} aria-pressed={active} aria-expanded={expanded}
    aria-keyshortcuts={shortcut?`${apple?'Meta':'Control'}+${shortcut}`:undefined}
    disabled={disabled} onMouseDown={event=>event.preventDefault()} onClick={run}>
    {modifier?<span className="markdown-tool-icon" aria-hidden="true">
      <Icon/><Modifier className="markdown-tool-modifier"/>
    </span>:<Icon aria-hidden="true"/>}
    {showLabel&&label}
  </button>
}

type LinkDraft={href:string,editing:boolean,invalid?:boolean}
type Popover='more'|LinkDraft|undefined

function selectedLink(editor:Editor){
  const {doc,selection:{$from,to}}=editor.state
  const mark=editor.schema.marks.link
  const range=getMarkRange($from,mark)
  if(!range||range.to<to)return
  const href=doc.nodeAt(range.from)?.marks.find(item=>item.type===mark)?.attrs.href
  return typeof href==='string'?href:undefined
}

function linkDraft(editor:Editor):LinkDraft{
  const href=selectedLink(editor)
  return {href:href??'',editing:!!href}
}

export function MarkdownToolbar({editor,onFind}:{editor:Editor,onFind?:()=>void}){
  const [,refresh]=useReducer(version=>version+1,0)
  const [popover,setPopover]=useState<Popover>()
  const [width,setWidth]=useState(0)
  const toolbar=useRef<HTMLDivElement>(null)
  const more=useRef<HTMLSpanElement>(null)
  const popup=useRef<HTMLDivElement>(null)
  const linkField=useRef<HTMLInputElement>(null)
  const link=typeof popover==='object'?popover:undefined
  const linkOpen=!!link

  useLayoutEffect(()=>{
    const element=toolbar.current!
    const update=()=>setWidth(element.clientWidth)
    update()
    const observer=new ResizeObserver(update)
    observer.observe(element)
    return ()=>observer.disconnect()
  },[])

  useEffect(()=>{
    const update=()=>refresh()
    const editorElement=editor.view.dom
    function keydown(event:KeyboardEvent){
      if(event.isComposing||event.keyCode===229||event.altKey||event.shiftKey||!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='k')return
      if(!editor.isEditable||!editor.can().setLink({href:'#'}))return
      event.preventDefault()
      setPopover(linkDraft(editor))
    }
    editor.on('transaction',update)
    editorElement.addEventListener('keydown',keydown)
    update()
    return ()=>{
      editor.off('transaction',update)
      editorElement.removeEventListener('keydown',keydown)
    }
  },[editor])

  useLayoutEffect(()=>{
    if(linkOpen){
      linkField.current?.focus()
      linkField.current?.select()
    }
  },[linkOpen])

  const moreOpen=popover==='more'
  useLayoutEffect(()=>{
    if(moreOpen)popup.current?.querySelector<HTMLElement>('button:enabled, select:enabled')?.focus()
  },[moreOpen])

  const hasPopover=!!popover
  useEffect(()=>{
    if(!hasPopover)return
    function dismiss(event:PointerEvent){
      if(event.target instanceof Node&&!toolbar.current?.contains(event.target))setPopover(undefined)
    }
    document.addEventListener('pointerdown',dismiss)
    return ()=>document.removeEventListener('pointerdown',dismiss)
  },[hasPopover])

  const inTable=isInTable(editor.state)
  const heading=levels.find(level=>editor.isActive('heading',{level}))
  const can=editor.can()
  const action=({run,mark,...item}:Tool,minWidth=item.minWidth):Action=>({
    ...item,minWidth,active:mark?editor.isActive(mark):undefined,disabled:!run(can.chain()).run(),
    run:()=>{setPopover(undefined);run(editor.chain().focus()).run()}
  })

  function applyLink(){
    if(!link)return
    const href=link.href.trim()
    if(!href)return
    if(!editor.can().setLink({href})){
      setPopover({...link,href,invalid:true})
      return
    }
    const chain=editor.chain()
    if(link.editing)chain.extendMarkRange('link')
    chain.setLink({href})
    if(!link.editing&&editor.state.selection.empty){
      chain.insertContent({type:'text',text:href}).unsetMark('link')
    }
    chain.scrollIntoView().run()
    editor.view.focus()
    setPopover(undefined)
  }

  function closePopover(){
    setPopover(undefined)
    if(moreOpen)more.current?.querySelector('button')?.focus()
    else editor.view.focus()
  }

  const linkAction:Action={label:'链接',icon:Link2,shortcut:'K',minWidth:inTable?202:0,
    active:linkOpen||!!selectedLink(editor),disabled:!can.setLink({href:'#'}),
    run:()=>linkOpen?closePopover():setPopover(linkDraft(editor))}
  const inline:Action[]=[
    ...marks.map(item=>action(item,inTable?Math.max(252,item.minWidth??0):item.minWidth)),
    linkAction
  ]
  const history:Action[]=[
    action({label:'撤销',icon:Undo2,shortcut:'Z',minWidth:452,run:chain=>chain.undo()}),
    action({label:'重做',icon:Redo2,minWidth:452,run:chain=>chain.redo()})
  ]
  const insert:Action[]=[
    action({label:'插入表格',icon:Table2,run:chain=>chain.insertTable({rows:3,cols:3,withHeaderRow:true})}),
    {label:'插入 Mermaid 图表',icon:Workflow,minWidth:320,run:()=>{setPopover(undefined);insertMermaid(editor)}}
  ]
  const find:Action[]=onFind?[{label:'在文档中查找',icon:Search,shortcut:'F',minWidth:inTable?370:482,
    run:()=>{setPopover(undefined);onFind()}}]:[]
  const columns=inTable?selectedRect(editor.state):undefined
  const headers=columns?columns.map.map.slice(columns.left,columns.right).map(offset=>columns.tableStart+offset):[]
  const alignment:Action[]=alignments.map(({label,icon,align})=>({
    label,icon,minWidth:414,
    active:headers.every(pos=>(editor.state.doc.nodeAt(pos)?.attrs.align??'left')===align),
    run:()=>{
      setPopover(undefined)
      editor.chain().focus().command(({tr})=>{
        for(const pos of headers)tr.setNodeAttribute(pos,'align',align)
        return true
      }).run()
    }
  }))
  const groups=inTable?[tableActions.map(item=>action(item)),alignment,inline,history,find]:[inline,blocks.map(item=>action(item)),insert,history,find]
  const paragraphInOverflow=!inTable&&width<216
  const visible=(item:Action)=>width>=(item.minWidth??0)
  const overflow=groups.flat().filter(item=>!visible(item))
  const hasOverflow=paragraphInOverflow||overflow.length>0
  const paragraph=<select aria-label="段落样式" title="段落样式" value={heading??0}
    onChange={event=>{
      const level=levels.find(value=>value===Number(event.currentTarget.value))
      const chain=editor.chain().focus()
      if(level)chain.setHeading({level}).run()
      else chain.setParagraph().run()
      setPopover(undefined)
    }}>
    <option value={0}>正文</option>
    {levels.map(level=><option key={level} value={level}>标题 {level}</option>)}
  </select>

  return <div className="markdown-toolbar" ref={toolbar}
    onBlur={event=>{
      if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))setPopover(undefined)
    }}
    onKeyDown={event=>{
      if(popover&&event.key==='Escape'&&!event.nativeEvent.isComposing&&event.nativeEvent.keyCode!==229){
        event.preventDefault()
        event.stopPropagation()
        closePopover()
      }
    }}>
    <div className="markdown-tools" role="group" aria-label="Markdown 格式">
      {!inTable&&!paragraphInOverflow&&paragraph}
      {groups.map((group,index)=>{
        const items=group.filter(visible)
        return items.length>0&&<div className="markdown-tool-group" key={index}
          role={inTable&&index===0?'group':undefined} aria-label={inTable&&index===0?'表格操作':undefined}>
          {items.map(item=><ToolButton key={item.label} action={item}/>)}
        </div>
      })}
      {hasOverflow&&<span ref={more} className="markdown-tool-group"><ToolButton expanded={moreOpen}
        action={{label:'更多格式',icon:Ellipsis,run:()=>moreOpen?closePopover():setPopover('more')}}/></span>}
    </div>
    {hasOverflow&&moreOpen&&<div className="markdown-tool-popover markdown-overflow-tools" ref={popup}
      role="group" aria-label="更多 Markdown 格式">
      {paragraphInOverflow&&paragraph}
      {overflow.map(item=><ToolButton key={item.label} action={item} showLabel/>)}
    </div>}
    {link&&<div role="group" className="markdown-tool-popover markdown-link-tools" aria-label="编辑链接">
      <input ref={linkField} aria-label="链接地址" placeholder="链接地址" value={link.href} aria-invalid={link.invalid}
        onChange={event=>setPopover({...link,href:event.currentTarget.value,invalid:false})}
        onKeyDown={event=>{
          if(event.key!=='Enter'||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return
          event.preventDefault()
          applyLink()
        }}/>
      <button type="button" className="markdown-link-apply" disabled={!link.href.trim()} onClick={applyLink}>应用</button>
      {link.editing&&<ToolButton action={{label:'移除链接',icon:Unlink2,run:()=>{
        editor.chain().extendMarkRange('link').unsetLink().run()
        editor.view.focus()
        setPopover(undefined)
      }}}/>}
      {link.invalid&&<span role="status">此链接地址无法应用</span>}
    </div>}
  </div>
}
