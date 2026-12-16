type Mermaid=typeof import('mermaid').default
let loading:Promise<Mermaid>|undefined

// The standalone build works in both the desktop WebView and file:// fixtures.
export function diagramRenderer(){
  return loading??=new Promise<Mermaid>((resolve,reject)=>{
    const script=document.createElement('script')
    script.src='./mermaid.min.js'
    script.onload=()=>resolve((window as Window & {mermaid?:Mermaid}).mermaid!)
    script.onerror=()=>{
      loading=undefined
      reject(Error('Mermaid 加载失败'))
    }
    document.head.append(script)
  }).then(renderer=>{
    renderer.initialize({startOnLoad:false,theme:'dark',securityLevel:'strict',suppressErrorRendering:true})
    return renderer
  })
}
