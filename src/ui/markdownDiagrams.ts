import type {Editor,NodeViewRenderer,NodeViewRendererProps} from '@tiptap/core'
import CodeBlock from '@tiptap/extension-code-block'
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

function diagramView({editor,node,getPos}:NodeViewRendererProps){
  const dom=document.createElement('div')
  dom.className='ply-mermaid'
  const toolbar=dom.appendChild(document.createElement('div'))
  toolbar.className='ply-mermaid-toolbar'
  toolbar.contentEditable='false'
  toolbar.append('Mermaid')
  const toggle=toolbar.appendChild(document.createElement('button'))
  toggle.type='button'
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
  status.setAttribute('role','status')

  let expanded=false,current=node.textContent,destroyed=false
  let timer:number|undefined,revision=0

  function showSource(open:boolean){
    expanded=open
    source.hidden=!open
    toggle.setAttribute('aria-expanded',String(open))
    toggle.textContent=editor.isEditable?(open?'完成编辑':'编辑图表'):(open?'收起源码':'查看源码')
  }
  function revealSelectedSource(){
    if(destroyed||expanded||!editor.isEditable||!editor.isFocused)return
    const position=getPos(),{$from}=editor.state.selection
    if(typeof position==='number'&&$from.depth>0&&$from.before()===position)showSource(true)
  }
  toggle.onclick=()=>{
    showSource(!expanded)
    if(!expanded){
      toggle.focus()
      return
    }
    const position=getPos()
    if(editor.isEditable&&typeof position==='number'){
      editor.commands.setTextSelection(position+1)
      editor.view.focus()
    }
  }
  showSource(false)
  editor.on('selectionUpdate',revealSelectedSource)
  editor.on('focus',revealSelectedSource)
  queueMicrotask(revealSelectedSource)

  function showStatus(message:string,failed=false){
    status.textContent=message
    status.hidden=!message
    status.classList.toggle('ply-mermaid-error',failed)
  }
  function render(delay=0){
    window.clearTimeout(timer)
    const request=++revision,definition=current
    const pending=()=>!destroyed&&request===revision
    if(!definition.trim()){
      preview.replaceChildren()
      showStatus('图表源码为空。')
      return
    }
    showStatus('正在渲染图表…')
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
          preview.innerHTML=svg
          showStatus('')
        }
      }catch(error){
        if(pending()){
          preview.replaceChildren()
          const reason=error instanceof Error?error.message:String(error)
          showStatus('无法渲染 Mermaid 图表。\n'+reason,true)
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
    stopEvent:({target})=>target instanceof Node&&(toolbar.contains(target)||preview.contains(target)),
    ignoreMutation:mutation=>mutation.type!=='selection'&&
      (mutation.type==='attributes'||!source.contains(mutation.target)),
    destroy(){
      destroyed=true
      window.clearTimeout(timer)
      editor.off('selectionUpdate',revealSelectedSource)
      editor.off('focus',revealSelectedSource)
    }
  } satisfies ReturnType<NodeViewRenderer>
}

export const MarkdownCodeBlock=CodeBlock.extend({
  parseMarkdown(token,helpers){
    return helpers.createNode('codeBlock',{language:token.lang||null},
      token.text?[helpers.createTextNode(token.text)]:[])
  },
  addKeyboardShortcuts(){
    return {...this.parent?.(),'Mod-a':()=>{
      const {$from,from,to}=this.editor.state.selection
      if(!mermaidLanguage($from.parent.attrs.language)||from===$from.start()&&to===$from.end())return false
      return this.editor.commands.setTextSelection({from:$from.start(),to:$from.end()})
    }}
  },
  addNodeView(){
    return props=>{
      if(mermaidLanguage(props.node.attrs.language))return diagramView(props)
      const dom=document.createElement('pre')
      const contentDOM=dom.appendChild(document.createElement('code'))
      const language=props.node.attrs.language
      if(language)contentDOM.className=(this.options.languageClassPrefix??'')+language
      return {dom,contentDOM}
    }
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

export function insertMermaid(editor:Editor){
  if(!editor.isEditable)return false
  return editor.chain().focus().insertContent({type:'codeBlock',attrs:{language:'mermaid'},content:[
    {type:'text',text:'flowchart LR\n  A[开始] --> B[结束]'},
  ]}).run()
}
