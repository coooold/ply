import {useImperativeHandle,useLayoutEffect,useRef,type Ref} from 'react'
import {Compartment,EditorState,type Extension,type StateEffect} from '@codemirror/state'
import {EditorView,drawSelection,highlightActiveLine,highlightActiveLineGutter,keymap,lineNumbers,showPanel,type DecorationSet} from '@codemirror/view'
import {defaultKeymap,history,historyField,historyKeymap,indentWithTab} from '@codemirror/commands'
import {bracketMatching,foldGutter,foldKeymap,foldState,unfoldEffect,HighlightStyle,indentOnInput,indentUnit,StreamLanguage,syntaxHighlighting} from '@codemirror/language'
import {gotoLine,highlightSelectionMatches,search,searchKeymap} from '@codemirror/search'
import {closeBrackets,closeBracketsKeymap} from '@codemirror/autocomplete'
import {css} from '@codemirror/lang-css'
import {go} from '@codemirror/lang-go'
import {html} from '@codemirror/lang-html'
import {javascript} from '@codemirror/lang-javascript'
import {json} from '@codemirror/lang-json'
import {markdown} from '@codemirror/lang-markdown'
import {php} from '@codemirror/lang-php'
import {intelligence,offset,position,type Navigation,type Position} from './editorIntelligence'
import {landing} from './editorNavigation'
import {python} from '@codemirror/lang-python'
import {rust} from '@codemirror/lang-rust'
import {protobuf} from '@codemirror/legacy-modes/mode/protobuf'
import {shell} from '@codemirror/legacy-modes/mode/shell'
import {toml} from '@codemirror/legacy-modes/mode/toml'
import {yaml} from '@codemirror/legacy-modes/mode/yaml'
import {tags} from '@lezer/highlight'
import {DEFAULT_EDITOR_THEME,EDITOR_THEMES,type EditorTheme} from '../domain/editorThemes.ts'
import type {Settings} from '../domain/workflow.ts'
import {preserveLineEndings,sourceText} from './editorLineEndings'
import {useChatAttachments} from './useChatAttachments'
import './code-editor.css'

export type CodeActions={jump:(target:Position)=>void,position:()=>Position,definition:()=>void,complete:()=>void}
type Props=Navigation&{
  ref:Ref<CodeActions>
  scope:object
  text:string
  writable:boolean
  settings:Pick<Settings,'font'|'tabs'|'wrap'|'numbers'>&Partial<Pick<Settings,'editorTheme'>>
  onChange:(text:string)=>void
}

type ReadingPosition={
  text:string
  writable:boolean
  selection:EditorState['selection']
  history:unknown
  folds:DecorationSet
  scroll:ReturnType<EditorView['scrollSnapshot']>
}
const readingPositions=new WeakMap<object,ReadingPosition>()

function language(path:string):Extension{
  switch(path.toLowerCase().split('.').pop()){
    case 'js':case 'mjs':case 'cjs':return javascript()
    case 'jsx':return javascript({jsx:true})
    case 'ts':case 'mts':case 'cts':return javascript({typescript:true})
    case 'tsx':return javascript({jsx:true,typescript:true})
    case 'css':return css()
    case 'go':return go()
    case 'html':case 'htm':return html()
    case 'json':return json()
    case 'md':case 'mdx':case 'markdown':return markdown()
    case 'php':case 'phtml':return php()
    case 'py':case 'pyi':return python()
    case 'rs':return rust()
    case 'proto':return StreamLanguage.define(protobuf)
    case 'sh':case 'bash':case 'zsh':return StreamLanguage.define(shell)
    case 'toml':return StreamLanguage.define(toml)
    case 'yaml':case 'yml':return StreamLanguage.define(yaml)
    default:return []
  }
}

const highlighting=syntaxHighlighting(HighlightStyle.define([
  {tag:[tags.keyword,tags.modifier,tags.operatorKeyword],color:'var(--code-token-keyword,#be9bf6)'},
  {tag:[tags.string,tags.regexp,tags.inserted],color:'var(--code-token-string,#8cd9ad)'},
  {tag:[tags.number,tags.bool,tags.atom,tags.deleted],color:'var(--code-token-number,#efb969)'},
  {tag:[tags.typeName,tags.className,tags.heading,tags.tagName],color:'var(--code-token-type,#86afff)'},
  {tag:[tags.comment,tags.quote,tags.meta],color:'var(--code-token-comment,#969da9)'},
  {tag:tags.function(tags.variableName),color:'var(--code-token-function,#accbff)'},
  {tag:tags.strong,fontWeight:'bold'},
  {tag:tags.emphasis,fontStyle:'italic'},
  {tag:[tags.link,tags.url],color:'var(--code-editor-accent,#96baff)',textDecoration:'underline'},
  {tag:tags.monospace,color:'var(--code-token-string,#8cd9ad)'}
]))
const editorAppearances={
  dark:EditorView.theme({}, {dark:true}),
  light:EditorView.theme({})
}
function editorAppearance(theme:EditorTheme=DEFAULT_EDITOR_THEME):Extension{
  return EDITOR_THEMES.find(option=>option.id===theme)?.dark?editorAppearances.dark:editorAppearances.light
}
const phrases=EditorState.phrases.of({
  Find:'查找',Replace:'替换',next:'下一处',previous:'上一处',all:'选择全部',
  'match case':'区分大小写',regexp:'正则', 'by word':'全字匹配',
  replace:'替换', 'replace all':'全部替换',close:'关闭查找',
  'Go to line':'跳转到行',go:'跳转', 'current match':'当前匹配', 'on line':'所在行',
  'Fold line':'折叠代码','Unfold line':'展开代码','Folded lines':'折叠行','Unfolded lines':'展开行',to:'至',
  'replaced match on line $':'已替换第 $ 行的匹配项', 'replaced $ matches':'已替换 $ 个匹配项'
})

function configure({path,writable,settings}:Props):Extension{
  return [EditorState.readOnly.of(!writable),EditorView.editable.of(writable),
    EditorView.contentAttributes.of({role:'textbox','aria-multiline':'true','aria-label':path,
      'aria-readonly':String(!writable),spellcheck:'false',tabindex:'0'}),
    EditorState.tabSize.of(settings.tabs),indentUnit.of(' '.repeat(settings.tabs)),
    settings.wrap?EditorView.lineWrapping:[],settings.numbers?lineNumbers():[],
    writable?[closeBrackets(),keymap.of([...closeBracketsKeymap,indentWithTab])]:[]]
}

const status=showPanel.of(view=>{
  const dom=document.createElement('div')
  dom.className='editor-status'
  const cursor=dom.appendChild(document.createElement('button'))
  cursor.title='转到行 (Ctrl + G)'
  cursor.onclick=()=>gotoLine(view)
  const indent=dom.appendChild(document.createElement('span'))
  const refresh=()=>{
    const {selection,doc,tabSize}=view.state
    const {line,character}=position(doc,selection.main.head)
    const count=selection.ranges.reduce((n,r)=>n+r.to-r.from,0)
    cursor.textContent=selection.ranges.length>1?selection.ranges.length+' 处选区':
      '行 '+(line+1)+'，列 '+(character+1)+(count?'（已选择 '+count+'）':'')
    indent.textContent='空格 '+tabSize
  }
  refresh()
  return {dom,update(u){if(u.selectionSet||u.docChanged||u.startState.tabSize!==u.state.tabSize)refresh()}}
})

export function CodeEditor(input:Props){
  const {path,root,scope,text,writable,settings}=input
  const {channel,add,documentPath}=useChatAttachments()
  const host=useRef<HTMLDivElement>(null)
  const editor=useRef<{view:EditorView;actions:CodeActions;replace:(text:string)=>void}>(null)
  const current=useRef(input)
  const context=useRef({channel,add,documentPath})
  const options=useRef(new Compartment())
  const theme=useRef(new Compartment())
  const editorTheme=settings.editorTheme??DEFAULT_EDITOR_THEME
  useLayoutEffect(()=>{current.current=input;context.current={channel,add,documentPath}})
  useLayoutEffect(()=>{
    const props=current.current
    const saved=readingPositions.get(scope)
    const restore=saved?.text===props.text?saved:undefined
    const tools=intelligence({path,root,notify:props.notify,
      canAttach:()=>!!context.current.channel,
      attachSelection:view=>{
        const {add,documentPath}=context.current
        const {doc,selection}=view.state
        add(selection.ranges.filter(range=>!range.empty).map(({from,to})=>({
          kind:'selection',name:path.split(/[\\/]/).at(-1)!,path,project:documentPath?.name,
          lines:[doc.lineAt(from).number,doc.lineAt(to-1).number],text:doc.sliceString(from,to)
        })))
      },
      onDefinition:(from,to)=>current.current.onDefinition(from,to),
      onBack:()=>current.current.onBack(),onForward:()=>current.current.onForward(),
      canBack:()=>current.current.canBack(),canForward:()=>current.current.canForward()},writable)
    let applied=props.text
    // Tauri adds a nonce to the startup style in packaged builds. Use the same
    // nonce for CodeMirror's generated stylesheet so the gutter stays styled.
    const nonce=host.current?.ownerDocument.querySelector<HTMLStyleElement>('#ply-startup-style')?.nonce
    const config=(source:string,selection?:EditorState['selection'])=>EditorState.create({doc:source,selection,extensions:[
      preserveLineEndings(source),options.current.of(configure(current.current)),language(path),tools.extension,
      nonce?EditorView.cspNonce.of(nonce):[],
      highlighting,theme.current.of(editorAppearance(current.current.settings.editorTheme)),
      // Returning from a modal can put the browser caret at the start of the
      // contenteditable. Restore CodeMirror's selection before the next input.
      EditorView.domEventHandlers({focus(_event,view){
        if(!view.state.selection.main.empty)queueMicrotask(()=>{
          const selection=view.contentDOM.ownerDocument.getSelection()
          if(!view.hasFocus||!selection?.isCollapsed)return
          const {anchor,head}=view.state.selection.main
          const start=view.domAtPos(anchor),end=view.domAtPos(head)
          selection.setBaseAndExtent(start.node,start.offset,end.node,end.offset)
        })
      }}),
      phrases,history(),drawSelection(),highlightActiveLine(),highlightActiveLineGutter(),
      foldGutter(),status,EditorState.allowMultipleSelections.of(true),EditorView.clickAddsSelectionRange.of(e=>e.altKey),
      restore&&selection?[historyField.init(()=>restore.history),foldState.init(()=>restore.folds)]:[],
      bracketMatching(),indentOnInput(),search({top:true}),highlightSelectionMatches(),
      keymap.of([...searchKeymap,...historyKeymap,...foldKeymap,...defaultKeymap]),
      EditorView.updateListener.of(update=>{
        if(update.docChanged&&current.current.writable){
          applied=sourceText(update.state)
          current.current.onChange(applied)
        }
      })
    ]})
    const view=new EditorView({state:config(props.text,restore?.selection),parent:host.current!,scrollTo:restore?.scroll})
    editor.current={view,actions:{
      position:()=>position(view.state.doc,view.state.selection.main.head),
      jump(target){
        const anchor=offset(view.state.doc,target)
        const effects:StateEffect<unknown>[]=[landing.of(anchor),EditorView.scrollIntoView(anchor,{y:'center'})]
        view.state.field(foldState).between(anchor,anchor,(from,to)=>{effects.push(unfoldEffect.of({from,to}))})
        view.dispatch({selection:{anchor},effects})
        view.focus()
      },
      definition:()=>void tools.definition(view),
      complete:()=>tools.complete(view)
    },replace(next){
      if(next===applied)return
      applied=next
      view.setState(config(next))
    }}
    const selectPlaceholder=()=>{
      const match=/^[ \t]*待补充[ \t]*$/m.exec(view.state.doc.toString())
      if(!match)return
      const anchor=match.index+match[0].indexOf('待补充')
      view.dispatch({selection:{anchor,head:anchor+3},scrollIntoView:true})
      view.focus()
    }
    if(props.writable&&!restore?.writable)selectPlaceholder()
    return ()=>{
      readingPositions.set(scope,{text:applied,writable:props.writable,selection:view.state.selection,scroll:view.scrollSnapshot(),
        history:view.state.field(historyField),folds:view.state.field(foldState)})
      editor.current=null
      view.destroy()
    }
  },[path,root,scope,writable])
  useImperativeHandle(input.ref,()=>editor.current!.actions,[path,root,scope,writable])
  useLayoutEffect(()=>{editor.current?.replace(text)},[text])
  useLayoutEffect(()=>{
    editor.current?.view.dispatch({effects:options.current.reconfigure(configure(current.current))})
  },[settings.tabs,settings.wrap,settings.numbers])
  useLayoutEffect(()=>{
    const view=editor.current?.view
    const appearance=editorAppearance(editorTheme)
    if(view&&theme.current.get(view.state)!==appearance){
      view.dispatch({effects:theme.current.reconfigure(appearance)})
    }
  },[editorTheme])
  return <div className="ply-code-editor" data-editor-theme={editorTheme} style={{fontSize:settings.font}} ref={host} onInput={event=>{
    // The search panel normally commits on keyup or blur. Commit pasted and IME text immediately.
    if(event.target instanceof HTMLInputElement&&event.target.matches('.cm-search .cm-textfield')){
      event.target.dispatchEvent(new Event('change'))
    }
  }}/>
}
