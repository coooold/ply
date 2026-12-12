type Mermaid=typeof import('mermaid').default
let loading:Promise<Mermaid>|undefined

// The standalone build works in both the desktop WebView and file:// fixtures.
export function loadMermaid(){
  return loading??=new Promise<Mermaid>((resolve,reject)=>{
    const script=document.createElement('script')
    script.src='./mermaid.min.js'
    script.onload=()=>resolve((window as Window & {mermaid?:Mermaid}).mermaid!)
    script.onerror=()=>{
      loading=undefined
      reject(Error('Mermaid 加载失败'))
    }
    document.head.append(script)
  })
}

