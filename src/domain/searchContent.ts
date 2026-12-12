import {extractSymbols,type StructureSymbol} from './structure.ts'
import {matchSearch,parseLocation} from './searchMatch.ts'
import type {Hit,SearchContent,SearchFile,SearchQuery} from './search.ts'

export const projectKey=(d:{root?:string,name:string})=>d.root?'root:'+d.root:'name:'+d.name
export const inScope=(file:Omit<SearchFile,'source'>,scope:string)=>!scope||(scope==='current'?file.current:projectKey(file.document)===scope)
export const byScore=(a:Hit,b:Hit)=>b.score-a.score

const types=new Set(['类','结构体','类型','接口','枚举','联合体','特征','记录','注解','消息'])
type Indexed=SearchContent&{symbols?:StructureSymbol[]}
export type Results={hits:Hit[],total:number}
export type IndexRequest={files?:SearchContent[],id:number,options:SearchQuery}
export type IndexReply={id:number,results:Results}

export function needsContent({value,category}:SearchQuery){
  if(category==='符号'||category==='类与类型')return true
  if(category==='文本')return !!value.trim()
  return category==='全部'&&!!value.trim()&&!value.trim().startsWith('/')&&!parseLocation(value).line
}

function textPattern({value,category,caseSensitive,wholeWord}:SearchQuery){
  if(category!=='文本'&&category!=='全部')return
  const literal=value.trim().replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')
  if(!literal)return
  const word='[\\p{L}\\p{N}_$]'
  const pattern=category==='文本'&&wholeWord?'(?<!'+word+')'+literal+'(?!'+word+')':literal
  return new RegExp(pattern,category==='文本'&&caseSensitive?'gu':'giu')
}

// Keep line previews small even when a file is minified. Columns are UTF-16 offsets.
function textMatches(file:Indexed,re:RegExp,add:(hit:Hit)=>void){
  const {document,text}=file
  re.lastIndex=0
  let line=1,start=0
  const newline=/\r\n?|\n/g
  let end=newline.exec(text)
  for(let match=re.exec(text);match;match=re.exec(text)){
    while(end&&end.index<match.index){
      start=newline.lastIndex
      line++
      end=newline.exec(text)
    }
    const from=Math.max(start,match.index-42)
    const to=Math.min(end?.index??text.length,match.index+match[0].length+85)
    const before=text.slice(from,match.index).trimStart()
    const title=before+text.slice(match.index,to).trimEnd()
    add({kind:'文本',title,document,score:file.current?105:100,line,character:match.index-start,
      ranges:[[before.length,before.length+match[0].length]]})
    if(!end)break
    re.lastIndex=newline.lastIndex
  }
}

function symbolMatches(file:Indexed,options:SearchQuery,add:(hit:Hit)=>void){
  const {document}=file
  const q=options.value.trim()
  const qualified=/[.# ]|::/.test(q)
  const symbols=file.symbols??=extractSymbols(document.path,file.text)
  for(const {name,kind,container,line,character} of symbols){
    if(options.category==='类与类型'&&!types.has(kind))continue
    const prefix=container?container+'.':''
    const title=prefix+name
    const direct=matchSearch(q,name)
    const match=direct??(qualified?matchSearch(q,title,q.includes(' ')?document.path:''):undefined)
    if(!match)continue
    const ranges=prefix&&direct?match.ranges.map(([a,b]):[number,number]=>[a+prefix.length,b+prefix.length]):match.ranges
    add({title,document,kind,line,character,ranges,score:match.score+(file.current?12:0)})
  }
}

// Reuse parsed declarations while typing. A newly arrived batch only searches its own files.
export class ContentIndex{
  private files:Indexed[]=[]
  private previous=''
  private results:Results={hits:[],total:0}
  private scanned=0

  add(file:SearchContent){this.files.push(file)}
  find(options:SearchQuery){
    const key=JSON.stringify(options)
    if(key!==this.previous){
      this.previous=key
      this.results={hits:[],total:0}
      this.scanned=0
    }
    if(!needsContent(options))return this.results
    const {hits}=this.results
    const trim=()=>{hits.sort(byScore);if(hits.length>options.limit)hits.length=options.limit}
    const add=(hit:Hit)=>{
      this.results.total++
      if(hits.length>=options.limit&&hit.score<=hits[options.limit-1].score)return
      hits.push(hit)
      if(hits.length===options.limit||hits.length>=options.limit*2)trim()
    }
    const re=textPattern(options)
    while(this.scanned<this.files.length){
      const file=this.files[this.scanned++]
      if(!inScope(file,options.scope))continue
      if(options.category!=='文本')symbolMatches(file,options,add)
      if(re)textMatches(file,re,add)
    }
    trim()
    return this.results
  }

  handle(message:IndexRequest):IndexReply{
    for(const file of message.files??[])this.add(file)
    return {id:message.id,results:this.find(message.options)}
  }
}
