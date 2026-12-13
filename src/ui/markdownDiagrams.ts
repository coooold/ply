import type {Editor,NodeViewRenderer,NodeViewRendererProps} from '@tiptap/core'
import CodeBlock from '@tiptap/extension-code-block'
import {Selection,TextSelection,type Transaction} from '@tiptap/pm/state'
import {loadMermaid} from './loadMermaid'
import './markdown-diagrams.css'

let initialized=false
let nextDiagram=0

async function diagramRenderer(){
  const renderer=await loadMermaid()
  if(!initialized){
    renderer.initialize({startOnLoad:false,theme:'dark',securityLevel:'strict',suppressErrorRendering:true})
    initialized=true
  }
  return renderer
}

function mermaidLanguage(language:unknown){
  return typeof language==='string'&&/^mermaid(?:\s|$)/i.test(language.trim())
}

function exitDiagram(tr:Transaction,position:number){
  const block=tr.doc.nodeAt(position)
  if(!block)return false
  const after=position+block.nodeSize,$after=tr.doc.resolve(after)
  const next=Selection.findFrom($after,1)
  if(next){
    tr.setSelection(next).scrollIntoView()
    return true
  }
  const paragraph=tr.doc.type.schema.nodes.paragraph,index=$after.index()
  if(!$after.parent.canReplaceWith(index,index,paragraph))return false
  tr.insert(after,paragraph.create())
  tr.setSelection(TextSelection.create(tr.doc,after+1)).scrollIntoView()
  return true
}

function button(parent:HTMLElement,label:string){
  const element=parent.appendChild(document.createElement('button'))
  element.type='button'
  element.textContent=label
  return element
}

function diagramView({editor,node,getPos}:NodeViewRendererProps){
  const dom=document.createElement('div')
  dom.className='ply-mermaid'
  const toolbar=dom.appendChild(document.createElement('div'))
  toolbar.className='ply-mermaid-toolbar'
  toolbar.contentEditable='false'
  toolbar.append('Mermaid')
  const actions=toolbar.appendChild(document.createElement('div'))
  actions.className='ply-block-actions'
  const enlarge=button(actions,'放大查看')
  enlarge.setAttribute('aria-label','放大查看图表')
  enlarge.disabled=true
  const toggle=button(actions,'')
  const source=dom.appendChild(document.createElement('pre'))
  source.className='ply-mermaid-source'
  const diagramId=++nextDiagram
  source.id='ply-mermaid-source-'+diagramId
  toggle.setAttribute('aria-controls',source.id)
  const preview=dom.appendChild(document.createElement('div'))
  preview.className='ply-mermaid-preview'
  preview.contentEditable='false'
  const status=dom.appendChild(document.createElement('div'))
  status.className='ply-mermaid-status'
  status.contentEditable='false'
  const message=status.appendChild(document.createElement('div'))
  message.setAttribute('role','status')
  const locate=button(status,'')
  const viewer=dom.appendChild(document.createElement('dialog'))
  viewer.className='ply-mermaid-viewer'
  viewer.contentEditable='false'
  viewer.setAttribute('aria-label','Mermaid 图表')
  const viewerToolbar=viewer.appendChild(document.createElement('div'))
  viewerToolbar.className='ply-mermaid-toolbar'
  viewerToolbar.append('Mermaid 图表')
  const viewerActions=viewerToolbar.appendChild(document.createElement('div'))
  viewerActions.className='ply-block-actions'
  const scale=button(viewerActions,'适应宽度')
  const close=button(viewerActions,'关闭')
  close.autofocus=true
  const canvas=viewer.appendChild(document.createElement('div'))
  canvas.className='ply-mermaid-preview'
  canvas.tabIndex=0

  let expanded=false,current=node.textContent,destroyed=false
  let timer:number|undefined,revision=0

  function showSource(open:boolean){
    expanded=open
    source.hidden=!open
    toggle.setAttribute('aria-expanded',String(open))
    toggle.textContent=editor.isEditable?(open?'完成编辑':'编辑图表'):(open?'收起源码':'查看源码')
    toggle.title=open&&editor.isEditable?'完成编辑（⌘ / Ctrl + Enter）':''
  }
  function syncSelectedSource(){
    if(destroyed||!editor.isEditable||!editor.isFocused)return
    const position=getPos(),{$from,$to,empty}=editor.state.selection
    const selected=typeof position==='number'&&$from.depth>0&&$to.parent===$from.parent&&$from.before()===position
    if(selected&&!expanded)showSource(true)
    if(!selected&&expanded&&empty)showSource(false)
  }
  function focusSource(offset=0){
    const position=getPos()
    if(editor.isEditable&&typeof position==='number'){
      editor.commands.setTextSelection(position+1+offset)
      editor.view.focus()
    }
  }
  toggle.onclick=()=>{
    const position=getPos()
    if(expanded&&editor.isEditable&&typeof position==='number'){
      if(editor.commands.command(({tr})=>exitDiagram(tr,position))){
        showSource(false)
        editor.view.focus()
      }
      return
    }
    showSource(!expanded)
    if(expanded)focusSource()
  }
  showSource(false)
  dom.addEventListener('reveal-source',()=>showSource(true))
  editor.on('selectionUpdate',syncSelectedSource)
  editor.on('focus',syncSelectedSource)
  queueMicrotask(syncSelectedSource)

  enlarge.onclick=()=>{
    preview.style.minHeight=`${preview.offsetHeight}px`
    canvas.replaceChildren(...preview.childNodes)
    preview.classList.add('ply-mermaid-placeholder')
    setCanvasWidth()
    viewer.showModal()
  }
  close.onclick=()=>viewer.close()
  viewer.onclose=()=>{
    preview.replaceChildren(...canvas.childNodes)
    preview.classList.remove('ply-mermaid-placeholder')
    preview.style.removeProperty('min-height')
  }
  scale.setAttribute('aria-pressed','false')
  scale.onclick=()=>{
    const fitted=canvas.classList.toggle('ply-mermaid-fit')
    scale.setAttribute('aria-pressed',String(fitted))
  }
  function setCanvasWidth(){
    const width=canvas.querySelector('svg')?.viewBox.baseVal.width
    canvas.style.setProperty('--ply-diagram-width',width?`${width}px`:'auto')
  }

  function showStatus(text:string,failed=false,line?:number){
    message.textContent=text
    status.hidden=!text
    status.classList.toggle('ply-mermaid-error',failed)
    locate.hidden=!line||!editor.isEditable
    if(line){
      locate.textContent=`定位到第 ${line} 行`
      locate.onclick=()=>{
        showSource(true)
        focusSource(current.split('\n').slice(0,line-1).reduce((offset,text)=>offset+text.length+1,0))
      }
    }
  }
  const renderedPreview=()=>viewer.open?canvas:preview
  function render(delay=0){
    window.clearTimeout(timer)
    const request=++revision,definition=current
    const pending=()=>!destroyed&&request===revision
    if(!definition.trim()){
      renderedPreview().replaceChildren()
      enlarge.disabled=true
      showStatus('图表源码为空。')
      return
    }
    if(enlarge.disabled)showStatus('正在渲染图表…')
    else showStatus('')
    timer=window.setTimeout(async()=>{
      const scratch=document.createElement('div')
      scratch.className='ply-mermaid-measure'
      scratch.setAttribute('aria-hidden','true')
      try{
        const renderer=await diagramRenderer()
        if(!pending())return
        document.body.append(scratch)
        const {svg}=await renderer.render(`${source.id}-diagram-${request}`,definition,scratch)
        if(pending()){
          renderedPreview().innerHTML=svg
          if(viewer.open)setCanvasWidth()
          enlarge.disabled=false
          showStatus('')
        }
      }catch(error){
        if(pending()){
          const reason=error instanceof Error?error.message:String(error)
          const line=Number(reason.match(/(?:parse|lexical) error on line (\d+)/i)?.[1])
          const previewNote=enlarge.disabled?'':' 正显示上次成功的预览。'
          showStatus(`无法渲染 Mermaid 图表。${previewNote}\n${reason}`,true,
            line>0&&line<=definition.split('\n').length?line:undefined)
        }
      }finally{
        scratch.remove()
      }
    },delay)
  }
  render()

  return {dom,contentDOM:source,
    update(next){
      if(next.type!==node.type||!mermaidLanguage(next.attrs.language))return false
      if(next.textContent!==current){
        current=next.textContent
        render(220)
      }
      return true
    },
    stopEvent:({target})=>target instanceof Node&&dom.contains(target)&&!source.contains(target),
    ignoreMutation:mutation=>mutation.type!=='selection'&&
      (mutation.type==='attributes'||!source.contains(mutation.target)),
    destroy(){
      destroyed=true
      window.clearTimeout(timer)
      editor.off('selectionUpdate',syncSelectedSource)
      editor.off('focus',syncSelectedSource)
    }
  } satisfies ReturnType<NodeViewRenderer>
}

function codeView({editor,node,getPos}:NodeViewRendererProps,prefix:string){
  const dom=document.createElement('div')
  dom.className='ply-code-block'
  const toolbar=dom.appendChild(document.createElement('div'))
  toolbar.className='ply-code-toolbar'
  toolbar.contentEditable='false'
  const language=editor.isEditable?button(toolbar,''):toolbar.appendChild(document.createElement('span'))
  const input=toolbar.appendChild(document.createElement('input'))
  input.setAttribute('aria-label','代码语言')
  input.placeholder='例如 javascript'
  input.spellcheck=false
  input.hidden=true
  const copy=button(toolbar,'复制')
  copy.setAttribute('aria-label','复制代码')
  copy.setAttribute('aria-live','polite')
  const pre=dom.appendChild(document.createElement('pre'))
  const contentDOM=pre.appendChild(document.createElement('code'))
  let current=node,timer:number|undefined

  function refreshLanguage(){
    const value=current.attrs.language||''
    language.textContent=value||'纯文本'
    if(editor.isEditable)language.setAttribute('aria-description',`当前语言：${language.textContent}`)
    if(value)contentDOM.className=prefix+value
    else contentDOM.removeAttribute('class')
  }
  refreshLanguage()

  function closeInput(commit:boolean){
    if(input.hidden)return
    const value=input.value.trim()||null,position=getPos()
    input.hidden=true
    language.hidden=false
    if(!commit||!editor.isEditable||typeof position!=='number'||value===(current.attrs.language||null))return
    editor.commands.command(({tr})=>{
      tr.setNodeMarkup(position,undefined,{...current.attrs,language:value})
      return true
    })
  }
  if(language instanceof HTMLButtonElement){
    language.title='更改代码语言'
    language.setAttribute('aria-label','更改代码语言')
    language.onclick=()=>{
      input.value=current.attrs.language||''
      language.hidden=true
      input.hidden=false
      input.focus()
      input.select()
    }
  }
  input.onblur=()=>closeInput(true)
  input.onkeydown=event=>{
    if(event.isComposing)return
    if(event.key==='Enter'){
      event.preventDefault()
      const position=getPos()
      closeInput(true)
      if(typeof position==='number'){
        const {$from,$to}=editor.state.selection
        if($from.parent!==$to.parent||!$from.depth||$from.before()!==position){
          editor.commands.setTextSelection(position+1)
        }
        editor.view.focus()
      }
    }
    if(event.key==='Escape'){
      event.preventDefault()
      event.stopPropagation()
      closeInput(false)
      language.focus()
    }
  }
  copy.onmousedown=event=>event.preventDefault()
  copy.onclick=async()=>{
    try{
      await navigator.clipboard.writeText(current.textContent)
      copy.textContent='已复制'
    }catch{
      copy.textContent='复制失败'
    }
    if(!dom.isConnected)return
    window.clearTimeout(timer)
    timer=window.setTimeout(()=>copy.textContent='复制',1500)
  }

  return {dom,contentDOM,
    update(next){
      if(next.type!==node.type||mermaidLanguage(next.attrs.language))return false
      const changed=next.attrs.language!==current.attrs.language
      current=next
      if(changed)refreshLanguage()
      return true
    },
    stopEvent:({target})=>target instanceof Node&&toolbar.contains(target),
    ignoreMutation:mutation=>mutation.type!=='selection'&&
      (mutation.type==='attributes'||!contentDOM.contains(mutation.target)),
    destroy(){window.clearTimeout(timer)}
  } satisfies ReturnType<NodeViewRenderer>
}

export const MarkdownCodeBlock=CodeBlock.extend({
  parseMarkdown(token,helpers){
    return helpers.createNode('codeBlock',{language:token.lang||null},
      token.text?[helpers.createTextNode(token.text)]:[])
  },
  addKeyboardShortcuts(){
    return {...this.parent?.(),
      'Mod-a':()=>{
        const {$from,$to,from,to}=this.editor.state.selection
        if($from.parent.type!==this.type||$to.parent!==$from.parent||from===$from.start()&&to===$from.end())return false
        return this.editor.commands.setTextSelection({from:$from.start(),to:$from.end()})
      },
      'Mod-Enter':()=>{
        const {$from,$to}=this.editor.state.selection
        if(!this.editor.isEditable||$from.parent.type!==this.type||$to.parent!==$from.parent||
          !mermaidLanguage($from.parent.attrs.language))return false
        return this.editor.commands.command(({tr})=>exitDiagram(tr,$from.before()))
      }
    }
  },
  addNodeView(){
    return props=>mermaidLanguage(props.node.attrs.language)?diagramView(props):codeView(props,this.options.languageClassPrefix??'')
  },
  renderMarkdown(node,helpers){
    const language=node.attrs?.language||''
    const source=helpers.renderChildren(node.content??[])
    const fenceCharacter=language.includes('`')?'~':'`'
    const longest=(source.match(fenceCharacter==='`'?/`+/g:/~+/g)??[])
      .reduce((length,run)=>Math.max(length,run.length),2)
    const fence=fenceCharacter.repeat(longest+1)
    return `${fence}${language}\n${source}\n${fence}`
  },
})

export function insertMermaid(editor:Editor,replace?:{from:number,to:number}){
  if(!editor.isEditable)return false
  const chain=editor.chain().focus()
  if(replace)chain.deleteRange(replace)
  return chain.insertContent({type:'codeBlock',attrs:{language:'mermaid'},content:[
    {type:'text',text:'flowchart LR\n  A[开始] --> B[结束]'},
  ]}).command(({tr})=>{
    const {$from}=tr.selection
    if($from.parent.type===editor.schema.nodes.codeBlock&&mermaidLanguage($from.parent.attrs.language)){
      tr.setSelection(TextSelection.create(tr.doc,$from.start(),$from.end())).scrollIntoView()
    }
    return true
  }).run()
}
