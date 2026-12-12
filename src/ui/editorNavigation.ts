import {StateEffect,StateField,type Text} from '@codemirror/state'
import {Decoration,EditorView,keymap,ViewPlugin,type DecorationSet,type ViewUpdate} from '@codemirror/view'
import {completionStatus} from '@codemirror/autocomplete'
import {identifierAt,localTargets,type NavigationKind} from '../domain/localNavigation.ts'
import type {Destination,Navigation,Position} from './editorIntelligence'
import './editor-navigation.css'

type Lookup=(doc:Text,pos:number,kind:NavigationKind)=>Promise<Destination[]>
type Token={from:number,to:number,name:string}
type Result={kind:NavigationKind,targets:Destination[]}
const labels={definition:'定义',declaration:'声明（抽象）',typeDefinition:'类型定义',implementation:'实现',references:'引用'}
const mac=/Mac/.test(navigator.platform)
const modifier=mac?'⌘':'Ctrl'
const mark=StateEffect.define<DecorationSet>()
export const landing=StateEffect.define<number>()
const highlights=StateField.define<DecorationSet>({
  create:()=>Decoration.none,
  update(value,tr){
    for(const effect of tr.effects){
      if(effect.is(mark))return effect.value
      if(effect.is(landing)){
        const token=word(tr.newDoc,effect.value)
        return Decoration.set(token
          ?Decoration.mark({class:'cm-jump-target'}).range(token.from,token.to)
          :Decoration.line({class:'cm-jump-line'}).range(tr.newDoc.lineAt(effect.value).from))
      }
    }
    return tr.docChanged||tr.selection?Decoration.none:value
  },
  provide:field=>EditorView.decorations.from(field)
})

function word(doc:Text,pos:number){
  const line=doc.lineAt(pos)
  const token=identifierAt(line.text,pos-line.from)
  if(token)return {name:token.name,from:line.from+token.from,to:line.from+token.to}
}

function location(doc:Text,pos:number):Position{
  const line=doc.lineAt(pos)
  return {line:line.number-1,character:pos-line.from}
}

function describe(to:Destination){
  return to.path+' · '+(to.line+1)+':'+(to.character+1)
}

export function navigation(file:Navigation,lookup?:Lookup){
  const plugin=ViewPlugin.fromClass(class{
    private hover?:Token
    private results:Result[]=[]
    private panel?:HTMLDivElement
    private timer?:number
    private leaveTimer?:number
    private epoch=0
    private command=false
    private listeners=new AbortController()
    private marked=false
    constructor(readonly view:EditorView){
      const {signal}=this.listeners
      const hide=()=>this.reset()
      window.addEventListener('blur',hide,{signal})
      window.addEventListener('resize',hide,{signal})
      view.scrollDOM.addEventListener('scroll',()=>{if(!this.command)hide()},{signal})
      document.addEventListener('pointerdown',e=>{
        if(!this.panel?.contains(e.target as Node)&&!view.dom.contains(e.target as Node))hide()
      },{signal,capture:true})
      document.addEventListener('keydown',event=>{
        if(event.key==='Escape'&&(this.hover||this.panel||this.command)){
          if(this.panel?.contains(document.activeElement))view.focus()
          this.reset()
        }else if(event.key===(mac?'Meta':'Control')&&this.hover&&!this.command&&!this.marked){
          this.schedule(this.hover,true)
        }
      },{signal})
    }
    update(update:ViewUpdate){
      if(update.docChanged||update.selectionSet)this.reset(false)
    }
    destroy(){this.listeners.abort();this.reset(false)}
    reset(clear=true){
      this.epoch++
      this.command=false
      this.hover=undefined
      this.results=[]
      clearTimeout(this.timer)
      clearTimeout(this.leaveTimer)
      this.panel?.remove()
      this.panel=undefined
      const marked=this.marked
      this.marked=false
      if(marked&&clear&&this.view.dom.isConnected)this.view.dispatch({effects:mark.of(Decoration.none)})
    }
    private valid(id:number){
      if(this.epoch!==id)return false
      if(this.view.dom.isConnected&&!document.querySelector('dialog[open],.editor-menu:popover-open'))return true
      this.reset()
      return false
    }
    private async resolve(pos:number,kind:NavigationKind,token?:Token):Promise<Result>{
      const {doc}=this.view.state
      let targets:Destination[]=[]
      if(lookup){
        try{
          const response=await lookup(doc,pos,kind)
          if(Array.isArray(response))targets=response.filter(t=>typeof t?.path==='string'&&Number.isInteger(t.line)&&Number.isInteger(t.character))
        }catch{/* Continue with local syntax when the language server is unavailable. */}
      }
      const origin=location(doc,token?.from??pos)
      const other=(t:Destination)=>t.path!==file.path||t.line!==origin.line||t.character!==origin.character
      if(kind!=='references')targets=targets.filter(other)
      if(!targets.length&&token)targets=localTargets(doc.toString(),file.path,pos,kind).filter(other)
      return {kind,targets}
    }
    private popup(pos:number){
      const rect=this.view.coordsAtPos(pos)
      if(!rect)return
      this.panel?.remove()
      const panel=this.panel=document.createElement('div')
      panel.className='editor-navigation'
      panel.popover='manual'
      panel.onpointerenter=()=>clearTimeout(this.leaveTimer)
      panel.onpointerleave=()=>this.leave()
      panel.onmousedown=e=>e.preventDefault()
      document.body.append(panel)
      panel.showPopover()
      const place=()=>{
        const {width,height}=panel.getBoundingClientRect()
        const top=rect.bottom+5+height<=innerHeight-6?rect.bottom+5:rect.top-height-5
        panel.style.left=Math.max(6,Math.min(rect.left-8,innerWidth-width-6))+'px'
        panel.style.top=Math.max(6,top)+'px'
      }
      return {panel,place}
    }
    private progress(pos:number,label:string){
      const box=this.popup(pos)
      if(!box)return
      box.panel.setAttribute('role','status')
      box.panel.textContent='正在查找'+label+'…'
      box.place()
    }
    private choose(pos:number,{kind,targets}:Result){
      const {view}=this
      const origin=location(view.state.doc,pos)
      const open=(target:Destination)=>{
        this.reset()
        file.onDefinition(origin,target)
      }
      if(!targets.length){this.reset();file.notify('未找到'+labels[kind]);return}
      if(targets.length===1)return open(targets[0])
      this.command=true
      const box=this.popup(pos)
      if(!box){this.reset();return}
      const {panel,place}=box
      const title=labels[kind]+' · '+targets.length+' 个位置'
      panel.setAttribute('role','listbox')
      panel.setAttribute('aria-label',title)
      panel.appendChild(document.createElement('strong')).textContent=title
      const sameFile=targets.every(t=>t.path===file.path&&t.line>=0&&t.line<view.state.doc.lines)
      const options=targets.map(target=>{
        const button=panel.appendChild(document.createElement('button'))
        button.setAttribute('role','option')
        button.title=describe(target)
        const path=button.appendChild(document.createElement('span'))
        path.textContent=(sameFile&&view.state.doc.line(target.line+1).text.trim())||target.path
        button.onfocus=()=>button.setAttribute('aria-selected','true')
        button.onblur=()=>button.setAttribute('aria-selected','false')
        button.appendChild(document.createElement('kbd')).textContent=(target.line+1)+':'+(target.character+1)
        button.onclick=()=>open(target)
        return button
      })
      panel.onkeydown=e=>{
        const at=options.indexOf(e.target as HTMLButtonElement)
        const index=e.key==='ArrowUp'?(at+options.length-1)%options.length:e.key==='ArrowDown'?(at+1)%options.length:
          e.key==='Home'?0:e.key==='End'?options.length-1:undefined
        if(index!==undefined){e.preventDefault();options[index].focus()}
        if(e.key==='Tab'){e.preventDefault();this.reset();view.focus()}
      }
      place()
      options[0].focus({preventScroll:true})
    }
    async go(pos:number,kind:NavigationKind,automatic=false){
      const {view}=this
      const token=word(view.state.doc,pos)
      const known=automatic&&token&&token.from===this.hover?.from?this.results[0]:undefined
      this.reset()
      this.command=true
      const id=this.epoch
      this.timer=window.setTimeout(()=>{if(this.valid(id))this.progress(pos,labels[kind])},160)
      let result=known||await this.resolve(pos,kind,token)
      if(automatic&&token)for(const fallback of ['declaration','implementation'] as const){
        if(result.targets.length||!this.valid(id))break
        const alternative=await this.resolve(pos,fallback,token)
        if(alternative.targets.length)result=alternative
      }
      if(!this.valid(id))return
      clearTimeout(this.timer)
      this.choose(pos,result)
    }
    private schedule(token:Token,fast:boolean){
      this.reset()
      this.hover=token
      const id=this.epoch
      this.timer=window.setTimeout(async()=>{
        if(!this.valid(id)||completionStatus(this.view.state))return
        const pos=token.from
        const first=await this.resolve(pos,'definition',token)
        if(!this.valid(id))return
        const results=first.targets.length?[first]:[]
        // On the declaration itself, offer its abstractions or concrete implementations.
        if(!results.length){
          for(const kind of ['declaration','implementation'] as const){
            const next=await this.resolve(pos,kind,token)
            if(!this.valid(id))return
            if(next.targets.length)results.push(next)
          }
        }
        if(!results.length)return
        this.results=results
        this.marked=true
        this.view.dispatch({effects:mark.of(Decoration.set(Decoration.mark({class:'cm-navigation-link'}).range(token.from,token.to)))})
        const box=this.popup(pos)
        if(!box)return
        const {panel,place}=box
        panel.setAttribute('role','group')
        panel.setAttribute('aria-label','符号导航')
        const heading=panel.appendChild(document.createElement('strong'))
        heading.textContent=token.name
        heading.appendChild(document.createElement('kbd')).textContent=modifier+' + 单击'
        for(const result of results){
          const {targets,kind}=result
          const button=panel.appendChild(document.createElement('button'))
          button.textContent='转到'+labels[kind]
          button.appendChild(document.createElement('span')).textContent=targets.length===1?describe(targets[0]):targets.length+' 个位置'
          button.onclick=()=>{this.reset();this.choose(pos,result)}
        }
        place()
      },fast?40:380)
    }
    move(e:MouseEvent){
      if(this.command||e.buttons)return
      if(!(e.target as Element).closest('.cm-line'))return this.leave()
      const pos=this.view.posAtCoords({x:e.clientX,y:e.clientY})
      const token=pos===null?undefined:word(this.view.state.doc,pos)
      if(!token)return this.leave()
      const end=this.view.coordsAtPos(token.to,-1)
      if(end&&e.clientX>end.right+1)return this.leave()
      clearTimeout(this.leaveTimer)
      if(this.hover?.from!==token.from)this.schedule(token,mac?e.metaKey:e.ctrlKey)
    }
    leave(){
      if(this.command||!this.hover)return
      clearTimeout(this.leaveTimer)
      this.leaveTimer=window.setTimeout(()=>this.reset(),140)
    }
  },{
    eventHandlers:{
      mousemove(e){this.move(e)},
      mouseleave(){this.leave()},
      contextmenu(){this.reset()},
      keydown(e){if(e.key!=='Control'&&e.key!=='Meta')this.reset()},
      mousedown(e,view){
        if(e.button===0&&(mac?e.metaKey:e.ctrlKey)){
          const pos=view.posAtCoords({x:e.clientX,y:e.clientY})
          const token=pos===null?undefined:word(view.state.doc,pos)
          if(pos!==null&&token&&e.clientX<=(view.coordsAtPos(token.to,-1)?.right??e.clientX)+1){
            e.preventDefault()
            view.focus()
            void this.go(pos,'definition',true)
            return true
          }
        }
        this.reset()
        return false
      }
    }
  })
  const go=(view:EditorView,kind:NavigationKind,pos=view.state.selection.main.head)=>{
    void view.plugin(plugin)?.go(pos,kind)
    return true
  }
  return {go,extension:[highlights,plugin,keymap.of([
    {key:'F12',run:view=>go(view,'definition')},
    {key:'Mod-F12',run:view=>go(view,'implementation')},
    {key:'Shift-F12',run:view=>go(view,'references')},
    {key:'Alt-ArrowLeft',run:()=>file.onBack()},
    {key:'Alt-ArrowRight',run:()=>file.onForward()}
  ])]}
}

