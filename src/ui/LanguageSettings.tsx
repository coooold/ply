import {useEffect,useState} from 'react'
import {invoke} from '../platform/persistence'

const languages=[
  {id:'js',label:'JavaScript / TypeScript',server:'typescript-language-server'},
  {id:'go',label:'Go',server:'gopls'},
  {id:'php',label:'PHP',server:'Intelephense'}
] as const
type Language=typeof languages[number]['id']
type Status={installed:boolean,canInstall:boolean,requirement:string}
type Statuses=Record<Language,Status>
type Install={busy?:boolean,error?:string}

// The installer keeps running when the settings dialog is dismissed.
const pending=new Map<Language,Promise<Status>>()

export function LanguageSettings(){
  const [statuses,setStatuses]=useState<Statuses>()
  const [loadError,setLoadError]=useState('')
  const [attempt,retry]=useState(0)
  const [installs,setInstalls]=useState<Partial<Record<Language,Install>>>({})
  useEffect(()=>{
    let active=true
    const current=new Map(pending)
    invoke<Statuses>('lsp_status').then(result=>{
      if(!active)return
      setStatuses(result)
      for(const [language,operation] of current)void observe(language,operation)
    }).catch(error=>{if(active)setLoadError(String(error))})
    return ()=>{active=false}
  },[attempt])

  function install(language:Language){
    const operation=invoke<Status>('install_lsp',{language})
    pending.set(language,operation)
    void observe(language,operation)
  }

  async function observe(language:Language,operation:Promise<Status>){
    setInstalls(previous=>({...previous,[language]:{busy:true}}))
    try{
      const result=await operation
      setStatuses(previous=>previous?{...previous,[language]:result}:previous)
      setInstalls(previous=>({...previous,[language]:{}}))
    }catch(error){
      setInstalls(previous=>({...previous,[language]:{error:String(error)}}))
    }finally{
      if(pending.get(language)===operation)pending.delete(language)
    }
  }

  if(loadError)return <>
    <p role="alert" className="amber">无法检测语言服务器 · {loadError}</p>
    <button type="button" className="btn" onClick={()=>{setLoadError('');retry(value=>value+1)}}>重新检测</button>
  </>
  if(!statuses)return <p role="status">正在检测语言服务器…</p>
  return <>
    <p className="note">语言服务器为编辑器提供代码补全和定义跳转。</p>
    {languages.map(({id,label,server})=>{
      const {installed,canInstall,requirement}=statuses[id]
      const {busy,error}=installs[id]??{}
      return <section className="languageSetting" aria-label={label} key={id}>
        <div className="prefField">
          <div>{label}<small>{server}</small></div>
          <div className="row languageAction">
            <small role="status" className={installed?'green':error?'amber':''}>
              {busy?'正在安装…':installed?'已安装':error?'安装失败':canInstall?'未安装':'缺少安装环境'}
            </small>
            {!installed&&<button type="button" className="btn" disabled={busy||!canInstall}
              onClick={()=>void install(id)}>{error?'重试安装':'安装'}</button>}
          </div>
        </div>
        {error?<p role="alert" className="note amber">{error}</p>:
          !installed&&!canInstall&&<p className="note">{requirement}</p>}
      </section>
    })}
  </>
}
