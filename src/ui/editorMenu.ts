import {redo,redoDepth,selectAll,toggleComment,undo,undoDepth} from '@codemirror/commands'
import {gotoLine,openSearchPanel} from '@codemirror/search'
import {Prec,type Extension} from '@codemirror/state'
import {EditorView,keymap,ViewPlugin,type ViewUpdate} from '@codemirror/view'
import type {NavigationKind} from './editorIntelligence'
import {openAfterContextMenuRelease} from './contextMenuRelease'
import './editor-menu.css'

type Actions={
  go:(view:EditorView,kind:NavigationKind,pos?:number)=>void
  complete:(view:EditorView)=>void
  back:()=>boolean
  forward:()=>boolean
  notify:(message:string)=>void
  canGo?:(view:EditorView,pos:number)=>boolean
  canBack?:()=>boolean
  canForward?:()=>boolean
  canAttach?:()=>boolean
  attachSelection?:(view:EditorView)=>void
}

type Item={label:string;shortcut?:string;title?:string;enabled?:boolean;run:()=>void}
const mac=typeof navigator!=='undefined'&&/Mac/.test(navigator.platform)
const mod=mac?'⌘':'Ctrl+'
const alt=mac?'⌥':'Alt+'
const shift=mac?'⇧':'Shift+'

function replaceSearch(view:EditorView){
  if(view.state.readOnly)return false
  openSearchPanel(view)
  const field=view.dom.querySelector<HTMLInputElement>('.cm-search [name=replace]')
  field?.focus()
  field?.select()
  return true
}

function clipboardEvent(view:EditorView,type:'copy'|'cut'|'paste',text?:string){
  const data=new DataTransfer()
  if(text!==undefined)data.setData('text/plain',text)
  view.contentDOM.dispatchEvent(new ClipboardEvent(type,{clipboardData:data,bubbles:true,cancelable:true}))
  return data
}

async function clipboard(view:EditorView,type:'copy'|'cut'|'paste',notify:Actions['notify']){
  const {doc,selection}=view.state
  const stillHere=()=>view.hasFocus&&view.dom.isConnected&&view.state.doc===doc&&selection.eq(view.state.selection)
  try{
    if(type==='paste'){
      const text=await navigator.clipboard.readText()
      if(text&&stillHere()&&!view.state.readOnly)clipboardEvent(view,type,text)
      return
    }
    // Let CodeMirror handle selection and linewise clipboard behavior in both paths.
    if(!view.dom.ownerDocument.execCommand?.('copy')){
      const data=clipboardEvent(view,'copy')
      await navigator.clipboard.writeText(data.getData('text/plain'))
    }
    if(type==='cut'&&stillHere()&&!view.state.readOnly)clipboardEvent(view,type)
  }catch{
    const label=type==='paste'?'粘贴':type==='cut'?'剪切':'复制'
    notify(`${label}失败，无法访问剪贴板`)
  }
}

function groups(view:EditorView,actions:Actions,pos:number):Item[][]{
  const {state}=view
  const writable=!state.readOnly
  const line=state.doc.lineAt(state.selection.main.from)
  const comments=state.languageDataAt<{line?:string;block?:{open:string;close:string}}>('commentTokens',line.from,1)[0]
  const canGo=actions.canGo?.(view,pos)
  const navigate=(label:string,kind:NavigationKind,shortcut?:string):Item=>({
    label,shortcut,enabled:canGo,run:()=>actions.go(view,kind,pos)
  })
  const selection=state.selection.ranges.some(range=>!range.empty)
  return [
    [navigate('转到定义','definition','F12'),
      {...navigate('转到声明','declaration'),title:'转到符号声明，例如抽象类或接口中的声明'},
      navigate('转到类型定义','typeDefinition'),navigate('转到实现','implementation',mod+'F12'),
      navigate('查找所有引用','references',shift+'F12')],
    [{label:'后退',shortcut:alt+'←',enabled:actions.canBack?.(),run:actions.back},
      {label:'前进',shortcut:alt+'→',enabled:actions.canForward?.(),run:actions.forward}],
    [{label:'撤销',shortcut:mod+'Z',enabled:writable&&undoDepth(state)>0,run:()=>undo(view)},
      {label:'重做',shortcut:mac?'⇧⌘Z':'Ctrl+Y',enabled:writable&&redoDepth(state)>0,run:()=>redo(view)}],
    [{label:'剪切',shortcut:mod+'X',enabled:writable&&state.doc.length>0,run:()=>void clipboard(view,'cut',actions.notify)},
      {label:'复制',shortcut:mod+'C',enabled:state.doc.length>0,run:()=>void clipboard(view,'copy',actions.notify)},
      {label:'粘贴',shortcut:mod+'V',enabled:writable,run:()=>void clipboard(view,'paste',actions.notify)},
      {label:'全选',shortcut:mod+'A',enabled:state.doc.length>0,run:()=>selectAll(view)}],
    ...(selection&&actions.canAttach?.()&&actions.attachSelection?[
      [{label:'将选区添加到对话',run:()=>actions.attachSelection!(view)}]
    ]:[]),
    [{label:'切换注释',shortcut:mod+'/',enabled:writable&&Boolean(comments?.line||comments?.block),run:()=>toggleComment(view)},
      {label:'代码补全',shortcut:mac?'⌃Space':'Ctrl+Space',enabled:writable,run:()=>actions.complete(view)}],
    [{label:'查找',shortcut:mod+'F',run:()=>openSearchPanel(view)},
      {label:'替换',shortcut:mac?'⌥⌘F':'Ctrl+H',enabled:writable,run:()=>replaceSearch(view)},
      {label:'转到行',shortcut:mac?'⌃G':'Ctrl+G',run:()=>gotoLine(view)}]
  ]
}

export function editorMenu(actions:Actions):Extension{
  const menuPlugin=ViewPlugin.fromClass(class{
    private menu?:HTMLDivElement
    private listeners?:AbortController

    constructor(readonly view:EditorView){}

    close(restoreFocus=false){
      const menu=this.menu
      if(!menu)return
      this.menu=undefined
      this.listeners?.abort()
      this.listeners=undefined
      if(menu.matches(':popover-open'))menu.hidePopover()
      menu.remove()
      if(restoreFocus)this.view.focus()
    }

    open(x:number,y:number,pos:number){
      this.close()
      const {view}=this
      const document=view.dom.ownerDocument
      const window=document.defaultView!
      const menu=this.menu=document.createElement('div')
      menu.className='editor-menu'
      menu.popover='auto'
      menu.setAttribute('role','menu')
      menu.setAttribute('aria-label','编辑器操作')
      const buttons:HTMLButtonElement[]=[]
      groups(view,actions,pos).forEach((items,index)=>{
        if(index){
          const line=menu.appendChild(document.createElement('div'))
          line.setAttribute('role','separator')
        }
        const group=menu.appendChild(document.createElement('div'))
        group.setAttribute('role','group')
        for(const {label,shortcut,title,enabled,run} of items){
          const button=group.appendChild(document.createElement('button'))
          button.type='button'
          button.tabIndex=-1
          button.disabled=enabled===false
          button.textContent=label
          if(title)button.title=title
          button.setAttribute('role','menuitem')
          if(shortcut){
            const hint=button.appendChild(document.createElement('span'))
            hint.textContent=shortcut
            hint.setAttribute('aria-hidden','true')
          }
          button.addEventListener('click',()=>{this.close(true);run()})
          if(!button.disabled)buttons.push(button)
        }
      })
      menu.addEventListener('keydown',event=>{
        const index=buttons.indexOf(event.target as HTMLButtonElement)
        switch(event.key){
          case 'ArrowDown':buttons[(index+1)%buttons.length].focus();break
          case 'ArrowUp':buttons.at(index<=0?-1:index-1)?.focus();break
          case 'Home':buttons[0].focus();break
          case 'End':buttons.at(-1)?.focus();break
          case 'Escape':this.close(true);break
          case 'Tab':this.close(true);return
          default:return
        }
        event.preventDefault()
        event.stopPropagation()
      })
      menu.addEventListener('contextmenu',event=>event.preventDefault())
      const listeners=this.listeners=new AbortController()
      menu.addEventListener('toggle',()=>{
        if(!menu.matches(':popover-open')&&this.menu===menu)this.close()
      })
      document.body.append(menu)
      menu.showPopover()
      const {width,height}=menu.getBoundingClientRect()
      menu.style.left=Math.max(4,Math.min(x,window.innerWidth-width-4))+'px'
      menu.style.top=Math.max(4,Math.min(y,window.innerHeight-height-4))+'px'
      buttons[0].focus({preventScroll:true})
      window.addEventListener('resize',()=>this.close(true),{signal:listeners.signal})
      window.addEventListener('blur',()=>this.close(),{signal:listeners.signal})
      const {scrollTop,scrollLeft}=view.scrollDOM
      view.scrollDOM.addEventListener('scroll',()=>{
        if(view.scrollDOM.scrollTop!==scrollTop||view.scrollDOM.scrollLeft!==scrollLeft)this.close(true)
      },{signal:listeners.signal})
    }

    update({docChanged,startState,state}:ViewUpdate){
      if(docChanged||startState.readOnly!==state.readOnly)this.close(true)
    }

    destroy(){this.close()}
  },{
    eventHandlers:{
      mousedown(event,view){
        if((event.button===2||(mac&&event.button===0&&event.ctrlKey&&!event.metaKey))&&view.scrollDOM.contains(event.target as Node)){
          return true
        }
        return false
      },
      contextmenu(event,view){
        if(!view.scrollDOM.contains(event.target as Node))return false
        if(!event.clientX&&!event.clientY)return openAtCursor(view)
        openAfterContextMenuRelease(event,view.dom,()=>{
          view.focus()
          const pos=view.posAtCoords({x:event.clientX,y:event.clientY},false)
          if(!view.state.selection.ranges.some(range=>!range.empty&&range.from<=pos&&pos<=range.to)){
            view.dispatch({selection:{anchor:pos}})
          }
          this.open(event.clientX,event.clientY,pos)
        })
        return true
      }
    }
  })

  function openAtCursor(view:EditorView){
    const pos=view.state.selection.main.head
    const coords=view.coordsAtPos(pos)??view.contentDOM.getBoundingClientRect()
    view.plugin(menuPlugin)?.open(coords.left,coords.bottom,pos)
    return true
  }

  return [menuPlugin,Prec.high(keymap.of([
    {key:'Shift-F10',run:openAtCursor},
    {key:'ContextMenu',run:openAtCursor},
    {key:'Ctrl-g',run:gotoLine},
    {key:'Ctrl-h',mac:'Alt-Mod-f',scope:'editor search-panel',run:replaceSearch}
  ]))]
}
