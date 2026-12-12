import {requestDirectories} from '../domain/directories.ts'
import {canFillPlans,fillPlans,parsePlan,planPrompt,requirementLink} from '../domain/requirements.ts'
import type {Request} from '../domain/workflow.ts'
import {ask,invoke} from '../platform/persistence'
import {useApp} from './context'
import {verifyGitFlow} from '../platform/gitFlow'
import {syncPlans} from '../application/planActions.ts'

async function linkedContent(url:string){
  const source=await invoke<string>('read_requirement_link',{url})
  // A detached template keeps scripts, images and frames inert.
  const template=document.createElement('template')
  template.innerHTML=source
  template.content.querySelectorAll('script,style,noscript,svg,nav,footer,template').forEach(el=>el.remove())
  const body=template.content.querySelector('article,main')??template.content
  const text=body.textContent?.replace(/\s+/g,' ').trim()
  if(!text)throw Error('链接中没有可读取的需求正文。')
  return text
}

export function usePlanning(){
  const {w,running,setRunning,edit,notify,loadProject}=useApp()

  return async (r:Request,supplement='')=>{
    const channel=r.talk
    if(!canFillPlans(r)||r.paused||running.some(job=>job.channel===channel))return
    const fail=(text:string)=>{edit(()=>{r.planError=text});notify(text)}
    const link=requirementLink(r.brief!)
    if(running.length>=w.limit){fail('并发已满，需求已保存。');return}
    const read=!!link&&!supplement
    setRunning(prev=>[...prev,{channel,agent:channel.agent,readingLink:read}])
    try{
      const content=supplement||(link?await linkedContent(link.href):r.brief!)
      if(r.paused||!canFillPlans(r))throw Error('需求已暂停或方案已变更。')
      if(read)setRunning(prev=>prev.map(job=>job.channel===channel?{...job,readingLink:false}:job))
      if(content.length>7000)notify('需求正文较长，本次生成使用前 7000 个字符。')
      await verifyGitFlow(r)
      const result=await ask(channel.agent,planPrompt(r,content.slice(0,7000)),channel.model,requestDirectories(r),{pstack:'initial'})
      const plan=parsePlan(result)
      if(r.paused||!canFillPlans(r))throw Error('需求已暂停或方案已变更、修订，已保留现有内容。')

      if(edit(()=>fillPlans(w,r,plan))&&r.primaryRoot){
        try{
          await syncPlans(r,edit)
          await loadProject(r.primaryRoot,true)
        }catch(error){fail('方案已保存在工作区，项目同步失败。'+String(error))}
      }
    }catch(error){
      fail('方案未生成。'+(error instanceof Error?error.message:String(error)))
    }finally{
      setRunning(prev=>prev.filter(job=>job.channel!==channel))
    }
  }
}
