import {useEffect,useRef,useState} from 'react'
import {Folder,FolderPlus,Plus,X} from 'lucide-react'
import {createFeatureBranch} from '../domain/featureBranch.ts'
import {availableProjects,createRequirement,requirementLink,type Association} from '../domain/requirements.ts'
import type {GitMode,RequirementExecutionMode} from '../domain/workflow.ts'
import {useI18n} from '../i18n'
import {prepareGitFlow,workflowNames} from '../platform/gitFlow'
import {storageInfo} from '../platform/persistence'
import {useApp} from './context'

export function NewRequest(){
  const {w,modal,edit,connect,preview,locked,initialBrief,projects,exclusive,loadProject,running}=useApp()
  const {t}=useI18n()
  const dialog=useRef<HTMLDialogElement>(null)
  const catalogOptions=availableProjects(w)
  const options=catalogOptions.filter(p=>projects.some(x=>x.root===p.root&&!x.folder))
  const [mode,chooseMode]=useState<GitMode>('default')
  const [feature]=useState(()=>createFeatureBranch())
  const [executionMode,setExecutionMode]=useState<RequirementExecutionMode>('auto')
  const [merge,setMerge]=useState(false)
  const [storage,setStorage]=useState('~/ply')
  useEffect(()=>{void storageInfo().then(([root])=>setStorage(root)).catch(()=>{})},[])
  const separator=storage.includes('\\')?'\\':'/'
  const treePath=[storage.replace(/[\\/]$/,''),'worktrees','〈需求 ID〉','〈项目 ID〉'].join(separator)
  const [brief,setBrief]=useState(initialBrief)
  const [input,setInput]=useState(''),[error,fail]=useState('')
  const [chosen,select]=useState<Association[]>(()=>{
    const currentChat=w.chats[w.chat]
    if(currentChat)return (currentChat.projects??[]).flatMap(p=>catalogOptions.filter(x=>x.root===p.root))
    const current=!w.requests.length&&preview?.project
    return current?[{name:current.name,root:current.root}]:[]
  })
  const catalog=useRef(w.projects)
  useEffect(()=>{
    const d=dialog.current!
    d.showModal()
    d.querySelector('textarea')?.focus()
    return ()=>d.close()
  },[])
  useEffect(()=>{
    if(catalog.current===w.projects)return
    catalog.current=w.projects
    const added=w.projects?.[0]
    if(added&&!added.folder){
      select(prev=>{
        const next={name:added.name,root:added.root}
        const index=prev.findIndex(p=>p.root===added.root||p.name.toLowerCase()===added.name.toLowerCase())
        return index>=0?prev.map((p,i)=>i===index?next:p):[...prev,next]
      })
      fail('')
    }
  },[w.projects])
  const questions=w.chats[w.chat]?.messages.filter(m=>m.from==='我'&&m.retryOf===undefined).map(m=>m.text).join('\n')
  const name=input.trim()
  const match=options.find(p=>p.name.toLowerCase()===name.toLowerCase())
  const pending:Association=match??{name}
  const hasProject=(project:Association)=>chosen.some(p=>(!!project.root&&p.root===project.root)||p.name.toLowerCase()===project.name.toLowerCase())
  const duplicate=hasProject(pending)
  const linked=!!chosen.length||!!match
  const available=options.filter(p=>!hasProject(p)&&p.name.toLowerCase().includes(name.toLowerCase()))
  function add(p:Association){
    if(!p.root)return fail('请从已添加的 Git 仓库中选择项目。')
    select(prev=>[...prev,p]);setInput('');fail('')
  }
  function close(){if(!locked)modal(null)}
  function submit(){
    if(locked)return
    const selection=name&&!duplicate?[...chosen,pending]:chosen
    if(!brief.trim())return fail('请填写需求内容或链接。')
    try{requirementLink(brief.trim())}catch(e){return fail((e as Error).message)}
    if(selection.some(p=>!p.root||!catalogOptions.some(x=>x.root===p.root&&x.name===p.name)))
      return fail('请先添加本地 Git 仓库，再选择关联项目。')
    void exclusive(async()=>{
      try{
        const flow=selection.length?await prepareGitFlow(w,selection,mode,merge,running,feature.id):undefined
        if(!edit(()=>{createRequirement(w,brief,selection,flow,undefined,executionMode)}))return
        modal(null)
        if(flow&&mode!=='worktree')for(const p of flow.workspaces)void loadProject(p.workspaceRoot,true).catch(()=>{})
      }catch(e){fail(e instanceof Error?e.message:String(e))}
    })
  }
  return <dialog ref={dialog} className="requestDialog" aria-label="新建需求" onCancel={e=>{e.preventDefault();close()}}>
    <form onSubmit={e=>{e.preventDefault();submit()}}>
      <div className="row"><h2>新建需求</h2><button type="button" aria-label="关闭" title="关闭" disabled={locked} onClick={close}><X/></button></div>
      <div className="dialogBody requirement" inert={locked}>
        <div className="row"><label htmlFor="brief">需求内容或链接</label>
          {questions&&!/^[a-z][\w+.-]*:\/\//i.test(brief.trim())&&<button type="button" className="blue" disabled={brief.includes(questions)} onClick={()=>{
            const value=[brief.trim(),questions].filter(Boolean).join('\n')
            if(value.length>3000)return fail('合并后超过 3000 字，请摘录本次会话的提问。')
            setBrief(value);fail('')
          }}>引用本次会话的提问</button>}
        </div>
        <textarea className="input" id="brief" placeholder="用一句话描述需求，或粘贴需求链接" maxLength={3000} value={brief}
          onChange={e=>{setBrief(e.target.value);fail('')}} onKeyDown={e=>{
            if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.nativeEvent.isComposing){e.preventDefault();submit()}
          }}/>
        <div className="row"><label htmlFor="projectInput">关联项目 <small>（可选）</small></label>
          <button type="button" className="blue" disabled={locked} onClick={()=>connect()}><FolderPlus/>添加本地项目</button>
        </div>
        <div className="projectPicker">
          {chosen.map((p,i)=><button key={p.name} type="button" className={'linkedProject'+(i===0?' active':'')} title={'移除 '+(p.root||p.name)}
            aria-label={'移除 '+p.name} onClick={()=>select(prev=>prev.filter(x=>x!==p))}><Folder/><span>{p.name}</span>{i===0&&<small>主项目</small>}<X/></button>)}
          <input id="projectInput" maxLength={80} value={input} placeholder={chosen.length?'继续添加项目':'搜索已添加的 Git 项目'} onChange={e=>{setInput(e.target.value);fail('')}}
            onKeyDown={e=>{
              if(e.nativeEvent.isComposing)return
              if(e.key==='Enter'){e.preventDefault();if(name&&!duplicate)add(pending)}
              if(e.key==='Backspace'&&!input)select(prev=>prev.slice(0,-1))
            }}/>
          {match&&!duplicate&&<button className="blue" type="button" onClick={()=>add(pending)}><Plus/>{chosen.length?'关联':'设为主项目'}</button>}
        </div>
        {!!available.length&&<div className="projectOptions">{available.map(p=><button type="button" key={p.root||p.name} title={p.root||p.name}
          onClick={()=>add(p)}><Plus/><span>{p.name}</span></button>)}</div>}
        {name&&!available.length&&!duplicate&&<p className="note amber">未找到项目，请先添加本地 Git 仓库。</p>}
        <fieldset className="git-mode" disabled={!linked}>
          <legend>开发方式</legend>
          <div>{(Object.keys(workflowNames) as GitMode[]).map(value=><label key={value}>
            <input type="radio" name="workflow" checked={mode===value} onChange={()=>{
              if((mode==='branch')!==(value==='branch'))setMerge(false)
              chooseMode(value)
              fail('')
            }}/>{workflowNames[value]}
          </label>)}</div>
          <small>{!linked?'关联 Git 项目后可选择开发方式。':mode==='default'?'在各项目原目录切换到默认分支，直接开发。':
            mode==='branch'?'从各自的默认分支创建新分支，在原目录切换并开发。':
            <>从默认分支创建新分支和工作树，原目录保持不变。<br/>{treePath}</>}</small>
          {linked&&mode!=='default'&&<small>{t('request.git.branchPreview')} <code>{feature.branch}</code></small>}
          {linked&&mode!=='default'&&<label><input type="checkbox" checked={merge} onChange={e=>setMerge(e.target.checked)}/>{mode==='branch'?'全部开发任务验收后自动合并到默认分支':'完成开发后合并到默认分支'}</label>}
          {linked&&mode!=='default'&&<small>{mode==='branch'&&merge?'自动交付会提交本需求的方案与已验收改动，再合并到默认分支。':
            `完成开发后，可在需求的「工作空间配置」中${merge?'合并已提交的改动':'确认保留分支'}。`}</small>}
        </fieldset>
        <fieldset className="git-mode request-mode">
          <legend>{t('request.execution.label')}</legend>
          <div>{(['auto','manual'] as const).map(value=><label key={value}>
            <input type="radio" name="executionMode" checked={executionMode===value} onChange={()=>setExecutionMode(value)}/>
            {t(`request.execution.${value}`)}
          </label>)}</div>
          <small>{t(`request.execution.${executionMode}Hint`)}</small>
        </fieldset>
        {error&&<p role="alert" className="amber">{error}</p>}
      </div>
      <div className="row bottom">
        <button type="button" className="btn" disabled={locked} onClick={close}>取消</button>
        <button disabled={locked||!brief.trim()} className="primary">{locked?'准备中…':'创建需求'}</button>
      </div>
    </form>
  </dialog>
}
