import {useLayoutEffect,useMemo,useRef,useState} from 'react'
import {FileDiff,GitCommit,MessageSquare,Plus,RefreshCw,X} from 'lucide-react'
import {projectsBusy,requestScope} from '../domain/directories.ts'
import {checkpointDiff,checkpointRestore,finishCheckpointRestore} from '../domain/checkpoints.ts'
import {markChanged} from '../domain/taskRuns.ts'
import {checkInvalidation,label,type Request,type Task,type TaskChange,type TaskChangeComment} from '../domain/workflow.ts'
import {readFile} from '../platform/projects'
import {commitFiles,restoreCheckpoint,snapshot,type FileChange} from '../platform/taskChanges'
import {useApp} from './context'
import {conversationOptions} from '../domain/agents.ts'
import {lineAnchor,taskDiff,type ChangeSide} from './taskChangesDiff'
import './task-changes.css'

type View='diff'|'comments'|'checkpoints'|'import'|'commit'
type Anchor=Pick<TaskChangeComment,'side'|'line'|'code'>
type ProjectRoot={root:string,name:string,projectRoot:string}

const fileKey=(file:Pick<FileChange,'root'|'path'>)=>JSON.stringify([file.root,file.path])
const location=(side:ChangeSide,line:number)=>(side==='old'?'原第 ':'新第 ')+line+' 行'
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error)
const fileStatus:Record<string,string>={added:'新增',modified:'修改',deleted:'删除'}

function projectRoots(request:Request,task:Task):ProjectRoot[]{
  const scope=requestScope(request).filter(project=>!task.scopedProject||project.name===task.project)
  const projects=scope.flatMap(project=>{
    if(!project.root)return []
    const workspace=request.gitFlow?.workspaces.find(ws=>ws.workspaceRoot===project.root||ws.projectRoot===project.root)
    return [{root:workspace?.workspaceRoot??project.root,projectRoot:workspace?.projectRoot??project.root,name:project.name}]
  })
  for(const root of [...(task.root?[task.root]:[]),...(task.changes??[]).map(file=>file.root)]){
    if(!projects.some(project=>project.root===root||project.projectRoot===root)){
      projects.push({root,projectRoot:root,name:root.split(/[\\/]/).at(-1)||task.project})
    }
  }
  return projects
}

function matches(current:FileChange,tracked:TaskChange){
  return current.before===tracked.base&&current.after===tracked.after&&
    Boolean(current.binary)===Boolean(tracked.binary)&&
    (current.status==='deleted')===(tracked.status==='deleted')&&
    (!tracked.branch||current.branch===tracked.branch)&&
    (tracked.baseVersion===undefined||current.beforeVersion===tracked.baseVersion)&&
    (tracked.afterVersion===undefined||current.afterVersion===tracked.afterVersion)
}

function hasEarlierChanges(file:TaskChange){
  return file.before!==file.base||
    (file.beforeVersion!==undefined&&file.baseVersion!==undefined&&file.beforeVersion!==file.baseVersion)
}

function groupFiles<T extends FileChange>(files:T[]){
  const groups=new Map<string,T[]>()
  for(const file of files){
    const group=groups.get(file.root)
    if(group)group.push(file)
    else groups.set(file.root,[file])
  }
  return [...groups]
}

function CommentState({comment,version}:{comment:TaskChangeComment,version:number}){
  if(comment.resolved)return <small className="green">已解决</small>
  if(comment.sentAt)return <small className="blue">已发送</small>
  return <small className="amber">{comment.version===version?'待发送':'版本已更新'}</small>
}

function ChangesDiff({file,comments,version,addComment}:{file:TaskChange,comments:TaskChangeComment[],version:number,addComment?:(anchor:Anchor,text:string)=>boolean}){
  const diff=useMemo(()=>file.binary?undefined:taskDiff(file.before,file.after),[file])
  const [active,setActive]=useState<Anchor>()
  const [drafts,setDrafts]=useState<Record<string,string>>({})
  const inputKey=active?`${active.side}:${active.line}`:''
  const text=drafts[inputKey]??''
  const byLine=new Map<string,TaskChangeComment[]>()
  for(const comment of comments){
    const key=`${comment.side}:${comment.line}`
    const group=byLine.get(key)
    if(group)group.push(comment)
    else byLine.set(key,[comment])
  }
  return <article className="task-change-patch" aria-label={'文件差异 · '+file.path}>
    <header className="task-change-file-title">
      <strong title={file.path}>{file.path}</strong>
      {diff&&<><span className="green">+{diff.added}</span><span className="amber">−{diff.removed}</span></>}
      {file.commit&&<small className="green" title={file.commit}>已提交 · {file.commit.slice(0,8)}</small>}
    </header>
    {file.binary?<p className="muted">二进制文件变更。</p>:!diff?<p className="muted">变更量过大，请打开文件查看。</p>:
      !diff.added&&!diff.removed?<p className="muted">文本内容无变化。</p>:<div className="task-change-lines">
        {diff.rows.map(row=>{
          if(row.kind==='gap')return <div className="task-change-gap" key={`gap:${row.new}`}>⋯ 隐藏 {row.count} 行未修改内容</div>
          const anchor=lineAnchor(row)
          const key=`${anchor.side}:${anchor.line}`
          const open=key===inputKey
          const anchored=byLine.get(key)?.filter(comment=>comment.code===anchor.code)??[]
          return <div className="task-change-line-group" key={key}>
            <div className={'task-change-line '+row.kind}>
              <span className="task-change-line-number" aria-label={row.old===undefined?undefined:'原第 '+row.old+' 行'}>{row.old}</span>
              <span className="task-change-line-number" aria-label={row.new===undefined?undefined:'新第 '+row.new+' 行'}>{row.new}</span>
              {addComment?<button type="button" className="task-change-line-comment" aria-expanded={open} aria-label={'评论'+location(anchor.side,anchor.line)}
                title={'评论'+location(anchor.side,anchor.line)} onClick={()=>setActive(open?undefined:anchor)}><Plus/></button>:<span/>}
              <span className="task-change-line-sign" aria-hidden="true">{row.kind==='add'?'+':row.kind==='remove'?'−':' '}</span>
              <code>{row.text}</code>
            </div>
            {anchored.map(comment=><div className="task-change-inline-comment" key={comment.id}>
              <MessageSquare aria-hidden="true"/><p>{comment.text}</p><CommentState comment={comment} version={version}/>
            </div>)}
            {open&&<form className="task-change-line-editor" onSubmit={event=>{
              event.preventDefault()
              if(text.trim()&&addComment?.(anchor,text.trim())){
                setDrafts(previous=>({...previous,[inputKey]:''}))
                setActive(undefined)
              }
            }}>
              <label>{location(anchor.side,anchor.line)}的评论<textarea autoFocus rows={2} placeholder="描述需要修改的内容" value={text}
                onChange={event=>setDrafts(previous=>({...previous,[inputKey]:event.target.value}))}/></label>
              <div className="row"><button type="button" onClick={()=>setActive(undefined)}>取消</button>
                <button type="submit" className="primary" disabled={!text.trim()}>添加评论</button></div>
            </form>}
          </div>
        })}
      </div>}
  </article>
}

function CommentHistory({comments,version,projectName,showFile,toggleResolved,focus}: {comments:TaskChangeComment[],version:number,
  projectName:(root:string)=>string,showFile:(comment:TaskChangeComment)=>void,toggleResolved:(comment:TaskChangeComment)=>void,
  focus?:{comment:string}}){
  const {setHistoryJump}=useApp()
  const target=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    if(!target.current)return
    target.current.focus({preventScroll:true})
    target.current.scrollIntoView({block:'nearest'})
    setHistoryJump()
  },[focus,setHistoryJump])
  const versions=[...new Set(comments.map(comment=>comment.version))].sort((a,b)=>b-a)
  return <div className="task-change-history" aria-label="评论记录">
    {!versions.length&&<p className="muted">暂无行级评论。打开文件差异，在对应行添加评论。</p>}
    {versions.map(number=><section key={number} className="task-change-comment-version">
      <h3>v{number} <small>{number===version?'当前版本':'历史版本'}</small></h3>
      {comments.filter(comment=>comment.version===number).map(comment=><article className="task-change-comment-card" key={comment.id}
        tabIndex={-1} ref={comment.id===focus?.comment?target:undefined}>
        <header><button type="button" className="task-change-comment-link" onClick={()=>showFile(comment)}
          disabled={number!==version} title={`${projectName(comment.root)} / ${comment.path}`}>
          {projectName(comment.root)} / {comment.path} · {location(comment.side,comment.line)}
        </button><CommentState comment={comment} version={version}/></header>
        <code>{comment.code||' '}</code><p>{comment.text}</p>
        <button type="button" onClick={()=>toggleResolved(comment)}>{comment.resolved?'重新打开':'标为已解决'}</button>
      </article>)}
    </section>)}
  </div>
}

function FileSelection({files,checked,toggle,projectName}:{files:FileChange[],checked:Set<string>,toggle:(key:string)=>void,projectName:(root:string)=>string}){
  return <div className="task-change-select-list">{groupFiles(files).map(([root,items])=><fieldset key={root}>
    <legend title={root}>{projectName(root)}</legend>
    {items.map(file=><label key={fileKey(file)} title={file.path}>
      <input type="checkbox" checked={checked.has(fileKey(file))} onChange={()=>toggle(fileKey(file))}/>
      <span>{file.path}</span><small>{fileStatus[file.status]??file.status}</small>
    </label>)}
  </fieldset>)}</div>
}

export function TaskChanges({request,task,onClose}:{request:Request,task:Task,onClose:()=>void}){
  const {w,running,locked,exclusive,send,edit,loadProject,historyJump}=useApp()
  const commentJump=historyJump&&'task' in historyJump&&historyJump.task===task?historyJump:undefined
  const [view,setView]=useState<View>(commentJump?'comments':'diff')
  useLayoutEffect(()=>{if(commentJump)setView('comments')},[commentJump])
  const [selected,select]=useState('')
  const [scanned,setScanned]=useState<FileChange[]>([])
  const [loading,setLoading]=useState(false)
  const [sending,setSending]=useState(false)
  const [checked,setChecked]=useState<Set<string>>(new Set())
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const [result,setResult]=useState('')
  const [roundId,setRound]=useState('')
  const [roundSelection,selectRoundFile]=useState('')
  const changes=[...new Map(task.changes?.map(file=>[fileKey(file),file])).values()]
  const projects=projectRoots(request,task)
  const name=(root:string)=>projects.find(project=>project.root===root||project.projectRoot===root)?.name??root
  const active=changes.find(file=>fileKey(file)===selected)??changes[0]
  const comments=task.changeComments??[]
  const pending=comments.filter(comment=>comment.version===task.rev&&!comment.sentAt&&!comment.resolved)
  const committable=changes.filter(change=>!change.commit)
  const associated=request.tasks.flatMap(item=>item.changes??[]).filter(change=>!change.commit)
  const importable=scanned.filter(file=>!associated.some(change=>fileKey(change)===fileKey(file)&&matches(file,change)))
  const rounds=task.changeCheckpoints??[]
  const round=rounds.find(item=>item.id===roundId)??rounds.at(-1)
  const roundFiles=useMemo(()=>round?checkpointDiff(round):[],[round])
  const roundFile=roundFiles.find(file=>fileKey(file)===roundSelection)??roundFiles[0]

  function switchView(next:View){
    setView(next)
    setChecked(new Set())
    setError('')
    setResult('')
  }

  function toggle(key:string){
    setChecked(previous=>{
      const next=new Set(previous)
      if(next.has(key))next.delete(key)
      else next.add(key)
      return next
    })
  }

  function addComment(file:TaskChange,anchor:Anchor,text:string){
    return edit(()=>{(task.changeComments??=[]).push({id:crypto.randomUUID(),version:task.rev,root:file.root,path:file.path,...anchor,text})})
  }

  async function sendFeedback(){
    if(sending||!pending.length)return
    setSending(true)
    setError('')
    setResult('')
    const items=pending.map(({root,path,side,line,code,text})=>({project:name(root),workspace:root,path,side,line,code,comment:text}))
    try{
      const prompt=`请在当前任务「${label(task)}」中修复下列 v${task.rev} 行级反馈。side 为 old 时指修改前的行号，为 new 时指修改后的行号。完成后说明修改与验证结果。\n\n${JSON.stringify(items,null,2)}`
      if(await send(task.talk,prompt)){
        const sentAt=new Date().toISOString()
        edit(()=>pending.forEach(comment=>{comment.sentAt=sentAt}))
        setResult(`已将 ${pending.length} 条评论发送至任务对话。`)
      }
    }catch(error){setError(errorText(error))}
    finally{setSending(false)}
  }

  async function readProjectChanges(){
    setLoading(true)
    setScanned([])
    setError('')
    const reads=await Promise.allSettled(projects.map(project=>snapshot(project.root)))
    setScanned(reads.flatMap(read=>read.status==='fulfilled'?read.value:[]))
    setError(reads.flatMap((read,index)=>read.status==='rejected'?[`${projects[index].name} · ${errorText(read.reason)}`]:[]).join('\n'))
    setLoading(false)
  }

  function importFiles(){
    const files=importable.filter(file=>checked.has(fileKey(file)))
    if(!files.length)return
    const imported=edit(()=>{
      markChanged(request,task)
      const existing=task.changes??[]
      task.changes=[...existing.filter(change=>change.commit||!files.some(file=>fileKey(change)===fileKey(file))),
        ...files.map(file=>({...file,base:file.before,baseVersion:file.beforeVersion}))]
      delete task.changesError
    })
    if(imported){
      select(fileKey(files[0]))
      switchView('diff')
      setResult(`已关联 ${files.length} 个文件。`)
    }
  }

  async function commitSelected(){
    const text=message.trim()
    const files=committable.filter(file=>checked.has(fileKey(file)))
    if(!text||!files.length||locked)return
    setError('')
    setResult('')
    const errors:string[]=[]
    let committed=0
    await exclusive(async()=>{
      for(const [root,items] of groupFiles(files)){
        try{
          const project=projects.find(project=>project.root===root)
          const roots=[root,project?.projectRoot??root]
          if(running.some(job=>job.roots?.some(activeRoot=>roots.includes(activeRoot)))||
            projectsBusy(w,running.filter(job=>!job.roots),roots))throw Error('请等待项目中的 Agent 结束后提交。')
          const live=await snapshot(root)
          const selectedFiles=items.map(item=>{
            const fresh=live.find(file=>file.path===item.path)
            if(!fresh||!matches(fresh,item))throw Error(`${item.path} 已变化，请从项目变更重新关联。`)
            return fresh
          })
          const hash=await commitFiles(root,text,selectedFiles)
          edit(()=>{
            for(const item of items)item.commit=hash
            const history=task.changeCommits??=[]
            history.push({root,hash,paths:items.map(item=>item.path),message:text,at:new Date().toISOString()})
          })
          committed+=items.length
          await loadProject(root,true).catch(error=>{errors.push(`${name(root)} · 提交已完成，刷新失败 · ${errorText(error)}`)})
        }catch(error){errors.push(`${name(root)} · ${errorText(error)}`)}
      }
    })
    if(committed)setResult(`已提交 ${committed} 个文件。`)
    if(errors.length)setError(errors.join('\n'))
    else setMessage('')
  }

  async function restoreRound(){
    if(!round||round.restoredAt||locked)return
    setError('')
    setResult('')
    await exclusive(async()=>{
      try{
        const plan=checkpointRestore(task,round.id)
        const roots=[...new Set(plan.files.map(file=>file.root))]
        const related=[...new Set(roots.flatMap(root=>[root,...projects.filter(p=>p.root===root).map(p=>p.projectRoot)]))]
        const affected=checkInvalidation(request,task)
        if(task.draft||affected.some(item=>item.talk.active||running.some(job=>job.channel===item.talk))||
          running.some(job=>job.roots?.some(root=>related.includes(root)))||
          projectsBusy(w,running.filter(job=>!job.roots),related))throw Error('请等待相关任务结束并交还人工编辑后恢复。')
        const editors=[...w.requests.map(item=>item.editor),...w.chats.map(chat=>chat.editor)]
        if(editors.some(editor=>editor?.tabs.some(tab=>tab.draft!==undefined&&plan.files.some(file=>file.root===tab.root&&file.path===tab.path))))
          throw Error('请先保存或放弃受影响的编辑器草稿。')
        await restoreCheckpoint(plan.files)
        const changes=new Map(plan.files.map(file=>[fileKey(file),file.restore]))
        const sources=await Promise.all(task.files.map(async file=>{
          const location={root:task.root??task.copyFrom??'',path:file.path}
          const change=changes.get(fileKey(location))
          if(!change)return file
          if(!change.present||change.binary)return undefined
          return await readFile(location.root,file.path).catch(()=>({...file,text:change.text}))
        }))
        const saved=edit(()=>{
          finishCheckpointRestore(request,task,plan)
          task.tabs=task.tabs.flatMap(index=>sources[index]?[sources.slice(0,index).filter(Boolean).length]:[])
          task.files=sources.filter(source=>source!==undefined)
          if(!task.files.length)task.view='diff'
        })
        if(saved){
          switchView('diff')
          setResult(`已恢复 ${plan.files.length} 个文件至所选轮次开始前。`)
        }
        const refresh=await Promise.allSettled(roots.map(root=>loadProject(root,true)))
        if(refresh.some(item=>item.status==='rejected'))setError('文件已恢复，项目文件列表刷新失败。')
      }catch(error){setError(errorText(error))}
    })
  }

  const available=view==='commit'?committable:importable
  const selectionCount=available.filter(file=>checked.has(fileKey(file))).length
  return <section className="task-changes" aria-label="任务代码变更">
    <header className="task-changes-header"><FileDiff aria-hidden="true"/><h2>代码变更</h2>
      <small title={label(task)}>{label(task)} · v{task.rev}</small>
      <button type="button" aria-label="关闭代码变更" title="关闭代码变更" onClick={onClose}><X/></button>
    </header>
    <nav className="task-changes-controls" aria-label="代码变更视图">
      <button type="button" className={view==='diff'?'active':''} aria-pressed={view==='diff'} onClick={()=>switchView('diff')}>差异 <small>{changes.length}</small></button>
      <button type="button" className={view==='comments'?'active':''} aria-pressed={view==='comments'} onClick={()=>switchView('comments')}>评论 <small>{comments.length}</small></button>
      {rounds.length>0&&<button type="button" className={view==='checkpoints'?'active':''} aria-pressed={view==='checkpoints'} onClick={()=>switchView('checkpoints')}>执行轮次 <small>{rounds.length}</small></button>}
      <span className="task-changes-spacer"/>
      {projects.length>0&&<button type="button" className={view==='import'?'active':''} aria-pressed={view==='import'} onClick={()=>{switchView('import');void readProjectChanges()}}>
        <Plus aria-hidden="true"/> 添加项目变更
      </button>}
      {(committable.length>0||!!task.changeCommits?.length)&&<button type="button" className={view==='commit'?'active':''} aria-pressed={view==='commit'} onClick={()=>switchView('commit')}>
        <GitCommit aria-hidden="true"/> Git 提交
      </button>}
    </nav>
    {(error||task.changesError)&&<p role="alert" className="task-change-notice amber">{error||task.changesError}</p>}
    {result&&<p role="status" className="task-change-notice green">{result}</p>}
    {view==='diff'&&(active?<div className="task-changes-split">
      <div className="task-changes-files" aria-label="已关联文件">{groupFiles(changes).map(([root,files])=><section key={root}>
        <h3 title={root}>{name(root)}</h3>
        {files.map(file=><button type="button" key={fileKey(file)} title={file.path} aria-current={file===active?'true':undefined}
          onClick={()=>select(fileKey(file))}><span>{file.path}</span><small className={file.commit?'green':''}>{file.commit?'已提交':fileStatus[file.status]??file.status}</small></button>)}
      </section>)}</div>
      <ChangesDiff key={`${fileKey(active)}:${task.rev}`} file={active} comments={comments.filter(comment=>comment.version===task.rev&&fileKey(comment)===fileKey(active))}
        version={task.rev} addComment={(anchor,text)=>addComment(active,anchor,text)}/>
    </div>:<p className="muted task-change-empty">尚无已关联的代码变更。</p>)}
    {view==='comments'&&<CommentHistory comments={comments} version={task.rev} projectName={name} focus={commentJump} showFile={comment=>{select(fileKey(comment));switchView('diff')}}
      toggleResolved={comment=>edit(()=>{comment.resolved=!comment.resolved})}/>}
    {view==='checkpoints'&&round&&roundFile&&<>
      <div className="task-checkpoint-controls">
        <select aria-label="选择执行轮次" value={round.id} onChange={event=>{setRound(event.target.value);selectRoundFile('');setError('')}}>
          {[...rounds].reverse().map(item=><option key={item.id} value={item.id}>v{item.version} · {item.title||'任务执行'}{item.restoredAt?' · 已恢复':''}</option>)}
        </select>
        <button type="button" disabled={locked||!!round.restoredAt} onClick={()=>void restoreRound()}>恢复至轮次开始前</button>
      </div>
      {!round.restoredAt&&rounds.slice(rounds.indexOf(round)+1).some(item=>!item.restoredAt)&&
        <p className="muted task-change-notice">恢复会一并撤销本任务后续轮次的文件改动。</p>}
      <div className="task-changes-split">
        <div className="task-changes-files" aria-label="轮次文件">{groupFiles(roundFiles).map(([root,files])=><section key={root}>
          <h3 title={root}>{name(root)}</h3>
          {files.map(file=><button type="button" key={fileKey(file)} title={file.path} aria-current={file===roundFile?'true':undefined}
            onClick={()=>selectRoundFile(fileKey(file))}><span>{file.path}</span><small>{fileStatus[file.status]}</small></button>)}
        </section>)}</div>
        <ChangesDiff key={`${round.id}:${fileKey(roundFile)}`} file={roundFile} comments={[]} version={round.version}/>
      </div>
    </>}
    {view==='import'&&<div className="task-change-action-area">
      <header><h3>选择要关联的项目文件</h3><button type="button" aria-label="刷新项目变更" title="刷新项目变更" disabled={loading} onClick={()=>void readProjectChanges()}><RefreshCw/></button></header>
      {loading?<p role="status" className="muted">正在读取项目变更…</p>:importable.length?<FileSelection files={importable} checked={checked} toggle={toggle} projectName={name}/>:
        <p className="muted">没有可添加的项目变更。</p>}
      <button type="button" className="primary" disabled={loading||!selectionCount||locked} onClick={importFiles}>关联{selectionCount?` ${selectionCount} 个`:'选中的'}文件</button>
    </div>}
    {view==='commit'&&<div className="task-change-action-area">
      {committable.length>0&&<form onSubmit={event=>{event.preventDefault();void commitSelected()}}>
        <h3>选择要提交的文件</h3>
        <FileSelection files={committable} checked={checked} toggle={toggle} projectName={name}/>
        {committable.some(file=>checked.has(fileKey(file))&&hasEarlierChanges(file))&&<p className="amber">选中的文件包含任务开始前已有的变更。Git 将提交文件的全部变更。</p>}
        <label className="task-change-message">提交信息<textarea rows={2} required value={message} onChange={event=>setMessage(event.target.value)} placeholder="概述本次提交"/></label>
        <button type="submit" className="primary" disabled={locked||!selectionCount||!message.trim()}>{locked?'正在处理…':`提交${selectionCount?` ${selectionCount} 个`:'选中的'}文件`}</button>
      </form>}
      {task.changeCommits?.length?<section className="task-change-commit-history" aria-label="提交记录"><h3>提交记录</h3>
        {[...task.changeCommits].reverse().map(commit=><article key={JSON.stringify([commit.root,commit.hash])}>
          <header><strong>{name(commit.root)}</strong><code title={commit.hash}>{commit.hash.slice(0,12)}</code></header>
          <p>{commit.message}</p><small>{commit.paths.join('、')}</small>
        </article>)}
      </section>:null}
    </div>}
    {(view==='diff'||view==='comments')&&pending.length>0&&<footer className="task-change-feedback">
      <span>{pending.length} 条评论待发送</span>
      <button type="button" className="primary" disabled={sending||locked} onClick={()=>void sendFeedback()}>
        {sending?'正在发送…':'交给 '+conversationOptions(task.talk).agent+' 修复'}
      </button>
    </footer>}
  </section>
}
