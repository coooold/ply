import {Node,Extension,type JSONContent} from '@tiptap/core'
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
  parseMarkdown:token=>token.block?literal(token.raw!):[]
})

export const extensions=[
  StarterKit.configure({codeBlock:false,paragraph:false,underline:false,trailingNode:{notAfter:['heading','orderedList','bulletList','taskList','blockquote']},
    link:{openOnClick:false,autolink:false}}),
  Paragraph.extend({
    parseMarkdown:(token,h)=>h.createNode('paragraph',{},h.parseInline(token.tokens??[]))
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

// Keep raw blocks, including their original line separators, when the lexer and
// editor agree on the document boundaries. A mixed list can span multiple nodes.
function originalBlocks(text:string,initial:DocumentNode){
  const normalized=text.replace(/\r\n?/g,'\n')
  const header=normalized.match(frontMatter)?.[0]??''
  const blocks=header?[header]:[]
  for(const token of markdown.instance.lexer(normalized.slice(header.length))){
    if(token.type!=='space')blocks.push(token.raw)
    else if(blocks.length)blocks[blocks.length-1]+=token.raw
  }
  if(initial.childCount!==blocks.length||blocks.join('')!==normalized)return []
  const endings=text.match(/\r\n?|\n/g)??[]
  let line=0
  return blocks.map(block=>{
    const raw=block.replace(/\n/g,()=>endings[line++])
    const separator=raw.match(/[\r\n]+$/)?.[0]??''
    return {value:raw.slice(0,raw.length-separator.length),separator}
  })
}

export function markdownWriter(text:string,initial:DocumentNode){
  const eol=text.match(/\r\n?|\n/)?.[0]??'\n'
  const blocks=originalBlocks(text,initial)
  const originals=new Map<DocumentNode,number>()
  initial.forEach((node,_,index)=>originals.set(node,index))
  return (doc:DocumentNode)=>{
    // The trailing empty paragraph lets the user type below a final table or diagram.
    const last=doc.lastChild
    if(last?.type.name==='paragraph'&&!last.content.size&&doc.childCount>1&&
      ['table','codeBlock','markdownLiteral','horizontalRule'].includes(doc.child(doc.childCount-2).type.name)){
      doc=doc.cut(0,doc.content.size-last.nodeSize)
    }
    if(doc.eq(initial))return text
    let output='',previous:number|undefined
    doc.forEach((node,_,index)=>{
      const prior=initial.maybeChild(index)
      const original=originals.get(node)??(prior?.eq(node)?index:undefined)
      const position=original??(node.type===prior?.type?index:undefined)
      if(index>0){
        const separator=previous!==undefined&&position===previous+1&&blocks[previous]?.separator
        output+=separator||eol+eol
      }
      const raw=original===undefined?undefined:blocks[original]?.value
      output+=raw??markdown.serialize(node.toJSON()).replace(/^\n+|\n+$/g,'').replace(/\n/g,eol)
      previous=position
    })
    if(output&&!/[\r\n]$/.test(output))output+=text.match(/\r\n?$|\n$/)?.[0]??''
    return output
  }
}
