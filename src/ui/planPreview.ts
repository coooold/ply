import {Marked,Renderer,type Tokens} from 'marked'
import {classHighlighter,highlightCode} from '@lezer/highlight'
import {goLanguage} from '@codemirror/lang-go'
import {jsonLanguage} from '@codemirror/lang-json'
import {javascript} from '@codemirror/lang-javascript'
import {phpLanguage} from '@codemirror/lang-php'
import {diagramRenderer} from './loadMermaid.ts'

type Project={name:string,root:string}
const escape=(text:string)=>text.replace(/[&<>"']/g,char=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[char]!))
const language=(info?:string)=>info?.trim().split(/\s+/,1)[0]?.toLowerCase()??''

function highlight(text:string,lang:string){
  const dialect=lang==='json'?jsonLanguage:lang==='go'?goLanguage:lang==='php'?phpLanguage:
    lang==='js'||lang==='javascript'?javascript().language:
    lang==='ts'||lang==='typescript'?javascript({typescript:true}).language:undefined
  if(!dialect)return escape(text)
  let output=''
  highlightCode(text,dialect.parser.parse(text),classHighlighter,(token,classes)=>{
    output+=classes?`<span class="${classes}">${escape(token)}</span>`:escape(token)
  },()=>{output+='\n'})
  return output
}

function externalLink(href:string){
  try{
    const url=new URL(href)
    if(url.protocol==='https:'||url.protocol==='http:'||url.protocol==='mailto:')return url.href
  }catch{/* Non-URL references remain plain text. */}
}

function headingId(text:string){
  return text.toLowerCase().trim().replace(/[^\p{L}\p{N}_\s-]/gu,'').replace(/\s+/g,'-')
}

function sourceLink(href:string,projects:readonly Project[]){
  const match=/^ply-source:([^/]+)\/(.+)#L([1-9]\d*)$/.exec(href)
  if(!match)return
  try{
    const name=decodeURIComponent(match[1]),path=decodeURIComponent(match[2]),line=Number(match[3])
    const matches=projects.filter(project=>project.name===name)
    if(matches.length!==1||!Number.isSafeInteger(line)||/^[a-z]:/i.test(path)||
      /[\\\0-\x1f\x7f]/.test(path)||path.split('/').some(part=>!part||part==='.'||part==='..'))return
    return {...matches[0],path,line}
  }catch{/* Invalid URL encoding is not a source location. */}
}

let nextDiagram=0
async function renderDiagram(source:string){
  const mermaid=await diagramRenderer()
  const scratch=document.createElement('div')
  scratch.className='ply-mermaid-measure'
  scratch.setAttribute('aria-hidden','true')
  document.body.append(scratch)
  try{
    // Keep the diagram definition, not document-provided renderer settings.
    const definition=source.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/,'')
      .replace(/%%\{[\s\S]*?\}%%/g,'')
    const {svg}=await mermaid.render('ply-plan-flow-'+(++nextDiagram),definition,scratch)
    const fragment=document.createElement('template')
    fragment.innerHTML=svg
    const graph=fragment.content.querySelector('svg')
    if(!graph)return ''
    const width=graph.viewBox.baseVal.width
    if(width>0)graph.setAttribute('width',String(width))
    return graph.outerHTML
  }finally{
    scratch.remove()
  }
}

const style=`
:root{color-scheme:dark;color:#d7dbe3;background:#1b1d21;font:14px/1.65 system-ui,sans-serif}
body{margin:0}
.ply-plan{max-width:900px;margin:auto;padding:24px clamp(16px,4vw,40px) 40px;overflow-wrap:anywhere}
.ply-plan h1,.ply-plan h2,.ply-plan h3{line-height:1.32;color:#eef0f5}
.ply-plan h1{margin:0 0 18px;font-size:1.65rem}
.ply-plan h2{margin:28px 0 10px;padding-bottom:6px;border-bottom:1px solid #35383f;font-size:1.25rem}
.ply-plan h3{margin:18px 0 8px;font-size:1.08rem}
.ply-plan p,.ply-plan ul,.ply-plan ol,.ply-plan blockquote{margin:0 0 12px}
.ply-plan li+li{margin-top:4px}
.ply-plan a,.ply-plan summary[data-ply-line]{color:#86afff;text-decoration:underline;text-underline-offset:2px}
.ply-plan span[data-ply-path] details{display:inline}
.ply-plan summary[data-ply-line]{display:inline;cursor:pointer}
.ply-plan summary[data-ply-line]::-webkit-details-marker{display:none}
.ply-plan :focus-visible{outline:2px solid #86afff;outline-offset:2px}
.ply-plan code,.ply-plan pre{font:12px/1.55 ui-monospace,SFMono-Regular,monospace}
.ply-plan code{padding:2px 4px;background:#292b31;border-radius:4px}
.ply-plan pre{margin:12px 0;padding:10px 12px;background:#222429;border:1px solid #35383f;border-radius:6px;overflow:auto}
.ply-plan pre code{padding:0;background:none}
.ply-plan img{max-width:100%;height:auto}
.ply-plan .plan-reference code{color:#b8bfcc}
.ply-plan .tok-keyword{color:#be9bf6}.ply-plan .tok-string{color:#8cd9ad}
.ply-plan .tok-number,.ply-plan .tok-bool,.ply-plan .tok-atom{color:#efb969}
.ply-plan .tok-typeName,.ply-plan .tok-tagName,.ply-plan .tok-propertyName{color:#86afff}
.ply-plan .tok-comment{color:#969da9}
.ply-plan blockquote{padding-left:12px;border-left:3px solid #526784;color:#b8bfcc}
.ply-plan hr{margin:20px 0;border:0;border-top:1px solid #35383f}
.ply-plan .plan-table,.ply-plan .plan-flow{max-width:100%;overflow:auto;margin:12px 0 18px}
.ply-plan table{width:100%;border-collapse:collapse}
.ply-plan th,.ply-plan td{min-width:5em;text-align:left;padding:7px 10px;border:1px solid #35383f;vertical-align:top}
.ply-plan th{background:#292b31;color:#eef0f5}
.ply-plan .plan-flow{padding:12px;background:#222429;border:1px solid #35383f;border-radius:6px}
.ply-plan .plan-flow svg{display:block;margin:auto;height:auto;max-width:none!important}
`

// Markdown is the editable source. The resulting snapshot uses the existing
// scriptless HTML preview and carries only project-scoped source locations.
export async function renderPlanPreview(markdown:string,projects:readonly Project[]){
  const diagrams=new Map<Tokens.Code,string>()
  const headings=new Map<string,number>()
  const renderer=new class extends Renderer{
    html({text}:Tokens.HTML|Tokens.Tag){return /^<br\s*\/?>$/i.test(text.trim())?'<br>':escape(text)}
    image({href,text,title}:Tokens.Image){
      if(!/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+={0,2}$/i.test(href))return escape(text)
      return `<img src="${escape(href)}" alt="${escape(text)}"${title?` title="${escape(title)}"`:''}>`
    }
    heading({text,tokens,depth}:Tokens.Heading){
      const key=headingId(text)
      const sequence=headings.get(key)??0
      headings.set(key,sequence+1)
      const id=key?` id="${escape(key)}${sequence?'-'+sequence:''}"`:''
      return `<h${depth}${id}>${this.parser.parseInline(tokens)}</h${depth}>`
    }
    link({href,tokens}:Tokens.Link){
      const label=this.parser.parseInline(tokens)
      const target=sourceLink(href,projects)
      if(target){
        return `<span data-ply-root="${escape(target.root)}" data-ply-path="${escape(target.path)}"><a href="#source" data-ply-line="${target.line}" title="${escape(target.path)}:${target.line}">${label}</a></span>`
      }
      if(/^#[\p{L}\p{N}_-]+$/u.test(href))return `<a href="${escape(href)}">${label}</a>`
      const address=externalLink(href)
      return address&&label!==escape(address)?`<span class="plan-reference">${label} <code>${escape(address)}</code></span>`:label
    }
    table(token:Tokens.Table){return `<div class="plan-table">${super.table(token)}</div>`}
    code(token:Tokens.Code){
      const diagram=diagrams.get(token)
      if(diagram!==undefined){
        if(diagram)return `<figure class="plan-flow" aria-label="Mermaid 流程图">${diagram}</figure>`
        return `<details class="plan-flow"><summary>无法渲染 Mermaid 流程图</summary><pre><code>${escape(token.text)}</code></pre></details>`
      }
      const lang=language(token.lang),code=highlight(token.text,lang)
      return `<pre><code${lang?` class="language-${escape(lang)}"`:''}>${code}</code></pre>`
    }
  }
  const parser=new Marked({gfm:true})
  parser.setOptions({renderer})
  const tokens=parser.lexer(markdown)
  const queue:Tokens.Code[]=[]
  parser.walkTokens(tokens,token=>{
    if(token.type==='code'&&language(token.lang)==='mermaid')queue.push(token as Tokens.Code)
  })
  for(const token of queue){
    let diagram=''
    try{diagram=await renderDiagram(token.text)}catch{/* Keep the rest of the plan readable. */}
    diagrams.set(token,diagram)
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style></head><body><main class="ply-plan">${parser.parser(tokens)}</main></body></html>`
}
