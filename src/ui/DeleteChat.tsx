import {useLayoutEffect, useRef, useState} from 'react'
import {removeSoloChat, type SoloChat} from '../domain/workflow.ts'
import {flush} from '../platform/persistence'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'

export function DeleteChat({chat, close}: {chat: SoloChat, close: () => void}) {
  const {w, running, exclusive, locked, edit, notify} = useApp()
  const {t} = useI18n()
  const title = t('sidebar.deleteChat')
  const ref = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  const confirm = () => exclusive(async () => {
    setError('')
    try {
      const run = running.find(job => job.channel === chat)?.run
      if (run) {
        await run.stop()
        await run.settled
      }
      await flush()
      if (edit(() => removeSoloChat(w, chat))) close()
      await flush()
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      if (w.chats.includes(chat)) setError(message)
      else notify(message)
    }
  })

  return <dialog ref={ref} className="delete-chat" aria-labelledby="delete-chat-title" aria-describedby="delete-chat-warning"
    onCancel={event => locked ? event.preventDefault() : close()}>
    <strong id="delete-chat-title">{title}</strong>
    <p>{t('sidebar.confirmDelete', {name: chat.title})}</p>
    <p className="amber" id="delete-chat-warning">{t('sidebar.deleteChatWarning')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="row bottom">
      <button className="btn" disabled={locked} onClick={close}>{t('common.cancel')}</button>
      <button className="primary" disabled={locked} onClick={confirm}>{locked ? t('sidebar.deleting') : title}</button>
    </div>
  </dialog>
}
