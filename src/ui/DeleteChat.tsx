import {useLayoutEffect, useRef, useState} from 'react'
import {removeSoloChat, type SoloChat} from '../domain/workflow.ts'
import {flush} from '../platform/persistence'
import {useApp} from './context'

export function DeleteChat({chat, close}: {chat: SoloChat, close: () => void}) {
  const {w, running, exclusive, locked, edit, notify} = useApp()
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
    <strong id="delete-chat-title">删除会话</strong>
    <p>确定删除「{chat.title}」吗？</p>
    <p className="amber" id="delete-chat-warning">将清除会话记录和草稿。关联项目及其文件会保留。</p>
    {error && <p role="alert">{error}</p>}
    <div className="row bottom">
      <button className="btn" disabled={locked} onClick={close}>取消</button>
      <button className="primary" disabled={locked} onClick={confirm}>{locked ? '正在删除…' : '删除会话'}</button>
    </div>
  </dialog>
}
