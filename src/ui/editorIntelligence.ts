import {Prec,type Text} from '@codemirror/state'
import {EditorView,keymap} from '@codemirror/view'
import {acceptCompletion,autocompletion,completeAnyWord,completeFromList,pickedCompletion,startCompletion,
  type Completion,type CompletionContext,type CompletionResult,type CompletionSource} from '@codemirror/autocomplete'
import {navigation} from './editorNavigation'
import {identifierAt,type NavigationKind} from '../domain/localNavigation.ts'
export type {NavigationKind} from '../domain/localNavigation.ts'
import {editorMenu} from './editorMenu'
import {invoke} from '../platform/persistence'

export type Position={line:number,character:number}
export type Destination=Position&{path:string}
export type Navigation={
  root?:string
  path:string
  onDefinition:(origin:Position,destination:Destination)=>void
  onBack:()=>boolean
  onForward:()=>boolean
  canBack:()=>boolean
  canForward:()=>boolean
  notify:(message:string)=>void
  canAttach?:()=>boolean
  attachSelection?:(view:EditorView)=>void
}

const serviceFile=/\.(?:[cm]?[jt]s|[jt]sx|go|php|phtml)$/i
const identifier=/[$_\p{ID_Continue}]+$/u
const kinds=['','text','method','function','class','property','variable','class','interface','namespace',
  'property','variable','constant','enum','keyword','text','text','text','text','text','constant','constant','type','text','text','type']
type Range={start:Position,end:Position}
type Edit={range:Range,newText:string}
type Item={
  label:string,kind?:number,detail?:string,sortText?:string,filterText?:string,insertText?:string
  textEdit?:Edit|{insert:Range,replace:Range,newText:string},additionalTextEdits?:Edit[]
}
type Suggestions=Item[]|{items:Item[]}|null

export function position(doc:Text,pos:number):Position{
  const line=doc.lineAt(pos)
  return {line:line.number-1,character:pos-line.from}
}

export function offset(doc:Text,{line,character}:Position){
  const row=doc.line(Math.max(1,Math.min(doc.lines,line+1)))
  return Math.min(row.to,row.from+Math.max(0,character))
}

function applyItem(doc:Text,item:Item):Completion['apply']{
  const edit=item.textEdit
  const insert=edit?.newText??item.insertText??item.label
  if(!edit&&!item.additionalTextEdits?.length)return insert
  return (view,completion,from,to)=>{
    // Ranges sent by the server belong to the queried snapshot, including auto-imports.
    if(view.state.doc!==doc||view.state.readOnly)return
    const range=edit&&('range' in edit?edit.range:edit.replace)
    const main={from:range?offset(doc,range.start):from,to:range?offset(doc,range.end):to,insert}
    const others=(item.additionalTextEdits??[]).map(({range,newText})=>({
      from:offset(doc,range.start),to:offset(doc,range.end),insert:newText
    }))
    const changes=view.state.changes([...others,main])
    view.dispatch({changes,selection:{anchor:changes.mapPos(main.to,1)},scrollIntoView:true,
      annotations:pickedCompletion.of(completion),userEvent:'input.complete'})
  }
}

function request<T>(file:Navigation,doc:Text,pos:number,kind:'completion'|NavigationKind){
  return invoke<T>('lsp_request',{root:file.root,path:file.path,text:doc.toString(),...position(doc,pos),kind})
}

async function localSuggestions(context:CompletionContext){
  const providers=context.state.languageDataAt<CompletionSource|readonly (string|Completion)[]>('autocomplete',context.pos)
  const results=await Promise.all([...providers,completeAnyWord].map(source=>
    (typeof source==='function'?source:completeFromList(source))(context)))
  const first=results.find(result=>result?.options.length)
  if(!first)return null
  const options=new Map<string,Completion>()
  for(const result of results){
    if(result?.from!==first.from||result.to!==first.to)continue
    for(const item of result.options)if(!options.has(item.label))options.set(item.label,item)
  }
  return {from:first.from,to:first.to,options:[...options.values()]}
}

function completions(file:Navigation){
  // Keep at most one request in flight for this buffer while a server is starting.
  let running:Promise<Suggestions>|undefined
  return async (context:CompletionContext):Promise<CompletionResult|null>=>{
    const token=context.matchBefore(identifier)
    if(!context.explicit&&!token&&!context.matchBefore(/(?:\.|->|::)$/))return null
    if(file.root&&serviceFile.test(file.path)){
      context.addEventListener('abort',()=>{},{onDocChange:true})
      if(running)await running.catch(()=>null)
      if(context.aborted)return null
      const doc=context.state.doc
      try{
        running=request<Suggestions>(file,doc,context.pos,'completion')
        const response=await running
        if(context.aborted)return null
        const items=Array.isArray(response)?response:response?.items
        if(items?.length){
          return {from:token?.from??context.pos,options:items.map(item=>({
            label:item.filterText||item.label,displayLabel:item.filterText?item.label:undefined,
            detail:item.detail,type:kinds[item.kind??0],sortText:item.sortText,boost:10,apply:applyItem(doc,item)
          }))}
        }
      }catch{
        // Local and syntax-aware suggestions remain available without a running server.
      }finally{running=undefined}
    }
    return localSuggestions(context)
  }
}

export function intelligence(file:Navigation,writable:boolean){
  const complete=(view:EditorView)=>{view.focus();startCompletion(view)}
  const nav=navigation(file,file.root&&serviceFile.test(file.path)?
    (doc,pos,kind)=>request<Destination[]>(file,doc,pos,kind):undefined)
  return {
    definition:(view:EditorView)=>nav.go(view,'definition'),
    complete,
    extension:[
      nav.extension,
      editorMenu({go:nav.go,complete,back:file.onBack,forward:file.onForward,notify:file.notify,
        canAttach:file.canAttach,attachSelection:file.attachSelection,
        canBack:file.canBack,canForward:file.canForward,
        canGo:(view,pos)=>!!identifierAt(view.state.doc.lineAt(pos).text,pos-view.state.doc.lineAt(pos).from)}),
      writable?[
        autocompletion({override:[completions(file)],activateOnTyping:!/\.(?:mdx?|markdown|txt)$/i.test(file.path),activateOnTypingDelay:180}),
        Prec.high(keymap.of([{key:'Tab',run:acceptCompletion}]))
      ]:[]
    ]
  }
}
