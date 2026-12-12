import {useEffect,useReducer,useState} from 'react'
import type {ChainedCommands,Editor} from '@tiptap/core'
import {Table,TableCell,TableHeader,TableKit} from '@tiptap/extension-table'
import {Plugin} from '@tiptap/pm/state'
import {Bold,Code,CodeXml,Italic,Link2,List,ListOrdered,Minus,Quote,Strikethrough,Table2,Workflow,type LucideIcon} from 'lucide-react'
import {insertMermaid} from './markdownDiagrams'
import './markdown-toolbar.css'

const table = Table.extend({
  addProseMirrorPlugins(){
    return [...(this.parent?.()??[]),new Plugin({
      appendTransaction(transactions,_oldState,state){
        if(!transactions.some(transaction=>transaction.docChanged))return null
        const {table,tableHeader,tableCell}=state.schema.nodes
        const tr=state.tr
        // Markdown uses the first row as the header and stores alignment per column.
        state.doc.descendants((node,tablePos)=>{
          if(node.type!==table)return
          const header=node.firstChild!
          node.forEach((row,rowOffset,rowIndex)=>{
            row.forEach((cell,cellOffset,column)=>{
              const type=rowIndex===0?tableHeader:tableCell
              const align=header.maybeChild(column)?.attrs.align??cell.attrs.align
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

type Tool={label:string,icon:LucideIcon,mark?:string,run:(chain:ChainedCommands)=>ChainedCommands}
const marks:Tool[]=[
  {label:'加粗',icon:Bold,mark:'bold',run:chain=>chain.toggleBold()},
  {label:'斜体',icon:Italic,mark:'italic',run:chain=>chain.toggleItalic()},
  {label:'删除线',icon:Strikethrough,mark:'strike',run:chain=>chain.toggleStrike()},
  {label:'行内代码',icon:Code,mark:'code',run:chain=>chain.toggleCode()}
]
const blocks:Tool[]=[
  {label:'无序列表',icon:List,mark:'bulletList',run:chain=>chain.toggleBulletList()},
  {label:'有序列表',icon:ListOrdered,mark:'orderedList',run:chain=>chain.toggleOrderedList()},
  {label:'引用',icon:Quote,mark:'blockquote',run:chain=>chain.toggleBlockquote()},
  {label:'代码块',icon:CodeXml,mark:'codeBlock',run:chain=>chain.toggleCodeBlock()},
  {label:'分隔线',icon:Minus,run:chain=>chain.setHorizontalRule()}
]
const levels=[1,2,3,4,5,6] as const

function ToolbarButton({label,icon:Icon,active,disabled,run}:{label:string,icon?:LucideIcon,active?:boolean,disabled?:boolean,run:()=>void}){
  return <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={disabled}
    onMouseDown={event=>event.preventDefault()} onClick={run}>
    {Icon?<Icon aria-hidden="true"/>:label}
  </button>
}

export function MarkdownToolbar({editor}:{editor:Editor}){
  const [,refresh]=useReducer(version=>version+1,0)
  const [link,setLink]=useState<{href:string,invalid?:boolean}>()
  useEffect(()=>{
    const update=()=>refresh()
    editor.on('transaction',update)
    update()
    return ()=>{editor.off('transaction',update)}
  },[editor])

  const inTable=editor.isActive('table')
  const heading=levels.find(level=>editor.isActive('heading',{level}))
  const can=editor.can()
  const tool=({label,icon,mark,run}:Tool,disabled=false)=><ToolbarButton key={label} label={label} icon={icon}
    active={mark?editor.isActive(mark):undefined} disabled={disabled||!run(can.chain()).run()}
    run={()=>run(editor.chain().focus()).run()}/>

  function applyLink(){
    const href=link?.href.trim()
    if(!href)return
    if(editor.chain().focus().extendMarkRange('link').setLink({href}).run())setLink(undefined)
    else setLink({href,invalid:true})
  }

  return <div className="markdown-toolbar">
    <div className="markdown-tools" role="group" aria-label="Markdown 格式">
      <select aria-label="段落样式" title="段落样式" value={heading??0} disabled={inTable}
        onChange={event=>{
          const level=levels.find(value=>value===Number(event.currentTarget.value))
          const chain=editor.chain().focus()
          if(level)chain.setHeading({level}).run()
          else chain.setParagraph().run()
        }}>
        <option value={0}>正文</option>
        {levels.map(level=><option key={level} value={level}>标题 {level}</option>)}
      </select>
      <div className="markdown-tool-group">
        {marks.map(item=>tool(item))}
        <ToolbarButton label="链接" icon={Link2} active={!!link||editor.isActive('link')}
          disabled={!can.setLink({href:'#'})} run={()=>setLink(link?undefined:{href:editor.getAttributes('link').href??''})}/>
      </div>
      <div className="markdown-tool-group">{blocks.map(item=>tool(item,inTable))}</div>
      <div className="markdown-tool-group">
        <ToolbarButton label="插入表格" icon={Table2} disabled={inTable}
          run={()=>editor.chain().focus().insertTable({rows:3,cols:3,withHeaderRow:true}).run()}/>
        <ToolbarButton label="插入 Mermaid 图表" icon={Workflow} disabled={inTable} run={()=>insertMermaid(editor)}/>
      </div>
    </div>
    {inTable&&<div className="markdown-tools markdown-table-tools" role="group" aria-label="表格操作">
      <ToolbarButton label="添加行" disabled={!can.addRowAfter()} run={()=>editor.chain().focus().addRowAfter().run()}/>
      <ToolbarButton label="删除行" disabled={!can.deleteRow()} run={()=>editor.chain().focus().deleteRow().run()}/>
      <ToolbarButton label="添加列" disabled={!can.addColumnAfter()} run={()=>editor.chain().focus().addColumnAfter().run()}/>
      <ToolbarButton label="删除列" disabled={!can.deleteColumn()} run={()=>editor.chain().focus().deleteColumn().run()}/>
      <ToolbarButton label="删除表格" run={()=>editor.chain().focus().deleteTable().run()}/>
    </div>}
    {link&&<div role="group" className="markdown-tools markdown-link-tools" aria-label="编辑链接"
      onKeyDown={event=>{
        if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setLink(undefined);editor.commands.focus()}
      }}>
      <input aria-label="链接地址" placeholder="链接地址" value={link.href} autoFocus aria-invalid={link.invalid}
        onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();applyLink()}}}
        onChange={event=>setLink({href:event.currentTarget.value})}/>
      <button type="button" disabled={!link.href.trim()} onClick={applyLink}>应用</button>
      {editor.isActive('link')&&<ToolbarButton label="移除链接" run={()=>{
        editor.chain().focus().extendMarkRange('link').unsetLink().run()
        setLink(undefined)
      }}/>}
      {link.invalid&&<span role="status">此链接地址无法应用</span>}
    </div>}
  </div>
}
