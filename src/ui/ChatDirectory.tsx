import {Folder} from 'lucide-react'
import {requestScope} from '../domain/directories.ts'
import {useApp} from './context'

export function ChatDirectory(){
  const {w,r,t,projects:available}=useApp()
  const solo=w.chats[w.chat]
  const scope=solo?(solo.projects??[]):requestScope(r,t).filter(p=>r.activeNode||!t.scopedProject||p.name===t.project)
  if(solo&&!scope.some(project=>project.root))return null
  const projects=scope.filter(project=>available.some(loaded=>project.root===loaded.root))
  const description=projects.map(project=>`${project.name} · ${project.root}`)
  const title=[solo?'':'继承自需求',...description].filter(Boolean).join('\n')
  const pending=scope.some(project=>project.root&&!w.projects?.some(saved=>saved.root===project.root&&saved.folder))

  return <div className="row chat-directory" role="group" aria-label="会话项目">
    <span className="row project-context" title={title||'在左栏关联项目'}>
      <Folder aria-hidden="true"/>
      <span>{projects.map(project=>project.name).join('、')||
        (pending?'项目待验证':'未关联 Git 项目')}</span>
    </span>
    {!solo&&<small>{!r.activeNode&&t.scopedProject?'任务项目':'继承自需求'}</small>}
  </div>
}
