import {useI18n} from '../i18n/index.ts'
import {Folder} from 'lucide-react'
import {requestScope} from '../domain/directories.ts'
import {useApp} from './context'

export function ChatDirectory(){
  const {t:tr}=useI18n()
  const {w,r,t,projects:available}=useApp()
  const solo=w.chats[w.chat]
  const scope=solo?(solo.projects??[]):requestScope(r,t).filter(p=>r.activeNode||!t.scopedProject||p.name===t.project)
  if(solo&&!scope.some(project=>project.root))return null
  const projects=scope.filter(project=>available.some(loaded=>project.root===loaded.root))
  const description=projects.map(project=>`${project.name} · ${project.root}`)
  const title=[solo?'':tr('chat.inherited'),...description].filter(Boolean).join('\n')
  const pending=scope.some(project=>project.root&&!w.projects?.some(saved=>saved.root===project.root&&saved.folder))

  return <div className="row chat-directory" role="group" aria-label={tr('chat.projects')}>
    <span className="row project-context" title={title||tr('chat.linkHint')}>
      <Folder aria-hidden="true"/>
      <span>{projects.map(project=>project.name).join('、')||
        (pending?tr('chat.pendingProject'):tr('chat.noProject'))}</span>
    </span>
    {!solo&&<small>{!r.activeNode&&t.scopedProject?tr('chat.taskProject'):tr('chat.inherited')}</small>}
  </div>
}
