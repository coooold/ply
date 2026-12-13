import {useLayoutEffect, useRef, useState} from 'react'
import {projectsBusy, requestThreads} from '../domain/directories.ts'
import {removeRequirement} from '../domain/requirements.ts'
import type {Request} from '../domain/workflow.ts'
import {flush, invoke} from '../platform/persistence'
import {useI18n} from '../i18n/index.ts'
import {useApp} from './context'

export function DeleteRequirement({request, close}: {request: Request, close: () => void}) {
  const {w, running, exclusive, locked, edit, forgetProjects, loadProject, notify} = useApp()
  const {t} = useI18n()
  const title = t('sidebar.deleteRequirement')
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
      const channels = new Set([request.talk, ...requestThreads(request)])
      const flow = request.gitFlow
      if (flow?.mode === 'branch' && projectsBusy(w, running.filter(job => !channels.has(job.channel)),
        flow.workspaces.map(ws => ws.projectRoot))) {
        throw Error(t('sidebar.deleteProjectBusy'))
      }
      const runs = running.flatMap(job => channels.has(job.channel) && job.run ? [job.run] : [])
      await Promise.all(runs.map(run => run.stop()))
      await Promise.all(runs.map(run => run.settled))
      if (!request.id) edit(() => {request.id = request.gitFlow?.id ?? crypto.randomUUID()})
      await flush()
      const roots = await invoke<string[]>('delete_requirement', {requestId: request.id})
      edit(() => removeRequirement(w, request))
      forgetProjects(roots)
      close()
      if (request.gitFlow?.mode === 'branch') {
        for (const {projectRoot} of request.gitFlow.workspaces)
          void loadProject(projectRoot, true).catch(reason => notify(String(reason)))
      }
      await flush()
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      if (w.requests.includes(request)) setError(message)
      else notify(message)
    }
  })

  return <dialog ref={ref} className="delete-requirement" aria-labelledby="delete-title" aria-describedby="delete-warning"
    onCancel={event => locked ? event.preventDefault() : close()}>
    <strong id="delete-title">{title}</strong>
    <p>{t('sidebar.confirmDelete', {name: request.title})}</p>
    <p className="amber" id="delete-warning">{t('sidebar.deleteRequirementWarning')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="row bottom">
      <button className="btn" disabled={locked} onClick={close}>{t('common.cancel')}</button>
      <button className="primary" disabled={locked} onClick={confirm}>{locked ? t('sidebar.deleting') : title}</button>
    </div>
  </dialog>
}
