import {Node,Extension,type JSONContent,type MarkdownToken} from '@tiptap/core'
import type {Node as DocumentNode} from '@tiptap/pm/model'
import {MarkdownManager} from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import Paragraph from '@tiptap/extension-paragraph'
import Image from '@tiptap/extension-image'
import {TaskList,TaskItem} from '@tiptap/extension-list'
import {markdownTable} from './MarkdownToolbar'
import {MarkdownCodeBlock} from './markdownDiagrams'

// Keep YAML, reference definitions and HTML blocks editable without interpreting them as prose.
function literal(text:string):JSONContent{
  return {type:'markdownLiteral',content:[{type:'text',text:text.trimEnd()}]}
}
const Literal=Node.create({
  name:'markdownLiteral',group:'block',content:'text*',marks:'',code:true,defining:true,
  renderHTML:()=>['pre',{'data-markdown-literal':''},['code',0]],
  parseHTML:()=>[{tag:'pre[data-markdown-literal]',preserveWhitespace:'full',priority:100}],
  markdownTokenName:'def',parseMarkdown:token=>literal(token.raw!),
  renderMarkdown:node=>node.content?.map(child=>child.text).join('')??''
})
const HtmlBlock=Extension.create({
  name:'htmlBlock',markdownTokenName:'html',
  parseMarkdown(token,h){
    if(!token.block)return []
    if(/^(?:<br\s*\/?>\s*)+$/i.test(token.raw!)){
      return h.createNode('paragraph',{},(token.raw!.match(/<br\s*\/?>/gi)??[]).map(()=>h.createNode('hardBreak')))
    }
    return literal(token.raw!)
  }
})

export const extensions=[
  StarterKit.configure({codeBlock:false,paragraph:false,underline:false,trailingNode:{notAfter:['heading','orderedList','bulletList','taskList','blockquote']},
    link:{openOnClick:false,autolink:false,
      isAllowedUri:(href,ctx)=>href.startsWith('ply-source:')||ctx.defaultValidate(href)}}),
  Paragraph.extend({
    parseMarkdown(token,h){
      const content=h.parseInline(token.tokens??[])
      // A single image is still inline in this editor. Keep its paragraph wrapper.
      return h.createNode('paragraph',{},content.length===1&&content[0].text==='\u00a0'?[]:content)
    },
    renderMarkdown:(node,h)=>h.renderChildren(node.content??[])
      // A leading, trailing or repeated hard break needs an explicit marker.
      .replace(/^(?: {2}\n)+|(?: {2}\n){2,}| {2}\n$/g,breaks=>'<br>'.repeat(breaks.length/3))
      // Text entered or pasted as a paragraph must stay a paragraph after reload.
      .replace(/^( {0,3})(#{1,6}|[-+])(?=[ \t]|$)/gm,'$1\\$2')
      .replace(/^( {0,3}\d{1,9})([.)])(?=[ \t]|$)/gm,'$1\\$2')
      .replace(/^( {0,3})([-=])(?=[ \t=-]*$)/gm,'$1\\$2')
  }),
  Image.configure({inline:true}),TaskList,TaskItem.configure({nested:true}),
  Literal,HtmlBlock,MarkdownCodeBlock,markdownTable
]
const markdown=new MarkdownManager({extensions})

const frontMatter=/^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n+|$)/
export function parseMarkdown(text:string){
  const normalized=text.replace(/\r\n?/g,'\n')
  const header=normalized.match(frontMatter)?.[0]??''
  const doc=markdown.parse(normalized.slice(header.length))
  if(header)doc.content!.unshift(literal(header))
  if(!doc.content?.length)doc.content=[{type:'paragraph'}]
  return doc
}

type SourceBlock={value:string,separator:string}
const absorbedBlankLines=/\n[^\S\n]*(?:\n[^\S\n]*)+$/
const trailingGap=/\n[\n\t ]*$/
const emptyParagraph=(node:DocumentNode|null|undefined)=>node?.type.name==='paragraph'&&!node.content.size

// A lexer token may produce several editor blocks, while blank lines can be
// absorbed into the preceding token. Keep the original text for each block.
function listParts(token:MarkdownToken,raw:string){
  const parts:string[]=[]
  let lastTask:boolean|undefined
  for(const item of token.items??[]){
    const itemRaw=item.raw??''
    const task=/^\s*[-+*]\s+\[[ xX]\]\s+/.test(itemRaw)
    if(task!==lastTask)parts.push('')
    parts[parts.length-1]+=itemRaw
    lastTask=task
  }
  const joined=parts.join('')
  if(parts.length<2||!joined.startsWith(raw))return [raw]
  const final=parts.pop()!
  return [...parts,final.slice(0,final.length+raw.length-joined.length)]
}

function originalBlocks(text:string,initial:DocumentNode){
  const normalized=text.replace(/\r\n?/g,'\n')
  const header=normalized.match(frontMatter)?.[0]??''
  const tokens:MarkdownToken[]=markdown.instance.lexer(normalized.slice(header.length))
  const blocks:SourceBlock[]=[]
  let prefix=''
  function gap(value:string){
    const previous=blocks.at(-1)
    if(previous)previous.separator+=value
    else prefix+=value
  }
  function block(raw:string){
    const leading=raw.match(/^(?:[ \t]*\n)+/)?.[0]??''
    const value=raw.slice(leading.length)
    const separator=value.match(trailingGap)?.[0]??''
    gap(leading)
    blocks.push({value:value.slice(0,value.length-separator.length),separator})
  }
  function space(raw:string,leading:boolean,trailing:boolean){
    // Match the editor parser's implicit paragraphs between Markdown blocks.
    const pairs=[...raw.matchAll(/\n\n/g)]
    let offset=0
    for(const pair of pairs.slice(0,leading||trailing?pairs.length:Math.max(0,pairs.length-1))){
      const position=pair.index+(leading?0:2)
      gap(raw.slice(offset,position))
      block('')
      offset=position
    }
    gap(raw.slice(offset))
  }
  if(header)block(header)
  tokens.forEach((token,index)=>{
    const last=index===tokens.length-1
    const tokenRaw=token.raw??''
    if(token.type==='space'){
      space(tokenRaw,index===0,last)
      return
    }
    const absorbed=tokens[index+1]?.type!=='space'?tokenRaw.match(absorbedBlankLines)?.[0]??'':''
    const raw=tokenRaw.slice(0,tokenRaw.length-absorbed.length)
    for(const part of token.type==='list'?listParts(token,raw):[raw])block(part)
    if(absorbed)space(absorbed,false,last)
  })
  if(initial.childCount!==blocks.length||prefix+blocks.map(({value,separator})=>value+separator).join('')!==normalized)return
  const endings=text.match(/\r\n?|\n/g)??[]
  let line=0
  const restore=(raw:string)=>raw.replace(/\n/g,()=>endings[line++])
  return {prefix:restore(prefix),blocks:blocks.map(({value,separator})=>({value:restore(value),separator:restore(separator)}))}
}

function renderBlock(node:DocumentNode){
  if(node.type.name==='markdownLiteral')return node.textContent
  return markdown.serialize(node.toJSON()).replace(/^\n+|\n+$/g,'')
}

const lineBreak=/\r\n?|\n/
function preserveBlockLines(node:DocumentNode,original:DocumentNode,value:string,raw:string,eol:string){
  if(node.type!==original.type)return value
  if(node.type.name==='table'){
    const rows=raw.split(lineBreak),updated=value.split(lineBreak)
    const header=node.firstChild!,oldHeader=original.firstChild!
    if(rows.length!==original.childCount+1||updated.length!==node.childCount+1||header.childCount!==oldHeader.childCount)return value
    const oldRows=new Map<DocumentNode,string>()
    original.forEach((row,_,index)=>oldRows.set(row,rows[index===0?0:index+1]))
    node.forEach((row,_,index)=>{
      const rowIndex=index===0?0:index+1
      // Column alignment is written only on the separator line.
      const prior=original.maybeChild(index)
      const sameCells=prior&&prior.childCount===row.childCount&&
        row.content.content.every((cell,i)=>cell.content.eq(prior.child(i).content))
      if(sameCells)updated[rowIndex]=rows[rowIndex]
      else if(oldRows.has(row))updated[rowIndex]=oldRows.get(row)!
    })
    let alignmentChanged=false
    header.forEach((cell,_,index)=>{alignmentChanged||=cell.attrs.align!==oldHeader.child(index).attrs.align})
    if(!alignmentChanged)updated[1]=rows[1]
    const endings=raw.match(/\r\n?|\n/g)??[]
    return updated.map((line,index)=>index===0?line:(endings[index-1]??eol)+line).join('')
  }
  if(node.type.name==='codeBlock'&&node.attrs.language===original.attrs.language){
    const fence=raw.match(/^( {0,3})(`{3,}|~{3,})[^\r\n]*(\r\n?|\n)/)
    if(fence){
      const lines=raw.split(lineBreak)
      const last=lines.at(-1)!
      // An edited line must not close the original fence early.
      const [,indent,marker,firstEol]=fence
      const closes=new RegExp('^ {0,3}'+marker[0]+'{'+marker.length+',}[ \\t]*$','m')
      if(lines.length>1&&closes.test(last)&&!closes.test(node.textContent)){
        const endings=raw.match(/\r\n?|\n/g)??[]
        const originalLines=original.textContent.split('\n')
        const body=node.textContent.split('\n').map((line,index)=>{
          const originalLine=lines[index+1]
          const rawLine=line===originalLines[index]&&index<lines.length-2?originalLine:line&&indent+line
          return rawLine+(endings[index+1]??eol)
        }).join('')
        return lines[0]+firstEol+body+last
      }
    }
  }
  return value
}

export function markdownWriter(text:string,initial:DocumentNode){
  const eol=text.match(/\r\n?|\n/)?.[0]??'\n'
  const source=originalBlocks(text,initial)
  const blocks=source?.blocks??[]
  const originals=new Map<DocumentNode,number>()
  initial.forEach((node,_,index)=>originals.set(node,index))
  const rendered=new WeakMap<DocumentNode,string>()
  return (doc:DocumentNode)=>{
    if(doc.eq(initial))return text
    // The trailing empty paragraph lets the user type below a final table or diagram.
    const last=doc.lastChild
    if(last&&emptyParagraph(last)&&!emptyParagraph(initial.lastChild)&&doc.childCount>1&&
      ['table','codeBlock','markdownLiteral','horizontalRule'].includes(doc.child(doc.childCount-2).type.name)){
      doc=doc.cut(0,doc.content.size-last.nodeSize)
    }
    if(doc.eq(initial))return text
    let output=source?.prefix??'',previous:number|undefined
    const positions:Array<number|undefined>=[]
    doc.forEach(node=>{positions.push(originals.get(node))})
    const matched=new Set(positions)
    doc.forEach((node,_,index)=>{
      if(positions[index]===undefined&&!matched.has(index)&&initial.maybeChild(index)?.eq(node))positions[index]=index
    })
    // Immutable editor nodes anchor unchanged runs after inserting or removing
    // blocks. Equal-length gaps retain their original separators when edited.
    let prior=-1,priorOriginal=-1
    for(let index=0;index<=positions.length;index++){
      const position=index===positions.length?initial.childCount:positions[index]
      if(position===undefined)continue
      if(index-prior===position-priorOriginal){
        for(let edited=prior+1;edited<index;edited++)positions[edited]=priorOriginal+edited-prior
      }
      prior=index
      priorOriginal=position
    }
    doc.forEach((node,_,index)=>{
      const position=positions[index]
      if(index>0){
        const separator=previous!==undefined&&position===previous+1&&node.type===initial.child(position).type&&
          doc.child(index-1).type===initial.child(previous).type&&blocks[previous]?.separator
        output+=separator||eol+eol
      }
      const block=position===undefined?undefined:blocks[position]
      const original=position===undefined?undefined:initial.child(position)
      if(block&&original?.eq(node))output+=block.value
      else{
        let value=rendered.get(node)
        if(value===undefined){
          value=renderBlock(node).replace(/\n/g,eol)
          rendered.set(node,value)
        }
        output+=block&&original?preserveBlockLines(node,original,value,block.value,eol):value
      }
      previous=position
    })
    if(previous===blocks.length-1)output+=blocks[previous]?.separator??''
    else if(output&&!/[\r\n]$/.test(output))output+=text.match(/\r\n?$|\n$/)?.[0]??''
    return output
  }
}
