import type {Editor,JSONContent} from '@tiptap/core'
import {Slice} from '@tiptap/pm/model'
import {closeHistory} from '@tiptap/pm/history'
import {handlePaste,isInTable} from '@tiptap/pm/tables'
import {parseMarkdown} from './markdownDocument'

// Excel and Sheets quote cells containing tabs, quotes or line breaks.
function spreadsheet(text:string):JSONContent|undefined{
  if(!text.includes('\t'))return
  const rows:string[][]=[]
  let row:string[]=[],cell='',quoted=false
  for(let i=0;i<text.length;i++){
    const char=text[i]
    if(quoted){
      if(char!=='"')cell+=char
      else if(text[i+1]==='"'){cell+='"';i++}
      else quoted=false
    }else if(!cell&&char==='"')quoted=true
    else if(char==='\t'||char==='\n'){
      row.push(cell)
      cell=''
      if(char==='\n'){rows.push(row);row=[]}
    }else cell+=char
  }
  if(quoted)return
  if(row.length||cell)rows.push([...row,cell])
  const cols=rows[0]?.length
  if(cols<2||rows.some(r=>r.length!==cols)||rows.every(r=>!r[0]))return
  return {type:'table',content:rows.map((r,index)=>({
    type:'tableRow',content:r.map(value=>({
      type:index?'tableCell':'tableHeader',content:value.split('\n').map(line=>({
        type:'paragraph',content:line?[{type:'text',text:line}]:[]
      }))
    }))
  }))}
}

const block=/^(?:#{1,6} |[-*+] |[0-9]+[.)] |> |~~~|\x60{3}|\|.*\||[^\n]*\|.*\n[ :|-]*\|)/m
const inline=/!?\[[^\]\n]*\]\([^)]+\)|\*\*.+?\*\*|__.+?__|~~.+?~~|\x60[^\n\x60]+\x60/

export function pasteMarkdown(editor:Editor,event:ClipboardEvent){
  const data=event.clipboardData
  const {state,view}=editor
  if(!editor.isEditable||!data||state.selection.$from.parent.type.spec.code||editor.isActive('code'))return false
  const text=data.getData('text/plain').replace(/\r\n?/g,'\n')
  // Preserve native rich text (including the editor's own slices) when available.
  if(!text||data.getData('text/html'))return false
  const grid=spreadsheet(text)
  if(!grid&&!block.test(text)&&!inline.test(text))return false
  const content=grid?[grid]:parseMarkdown(text).content!
  const single=content.length===1?content[0]:undefined
  // Successive pastes must be independently undoable, even within one cell.
  view.dispatch(closeHistory(state.tr))
  if(single?.type==='table'&&isInTable(state)){
    const table=editor.schema.nodeFromJSON(single)
    return handlePaste(view,event,new Slice(table.content,0,0))
  }
  if(single?.type==='paragraph')return !!single.content?.length&&editor.commands.insertContent(single.content)
  if(isInTable(state))return false
  return editor.commands.insertContent(content)
}
