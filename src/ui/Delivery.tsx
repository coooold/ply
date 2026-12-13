import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {Settings2,X} from 'lucide-react'
import {useApp} from './context'
import {requestScope} from '../domain/directories.ts'
import {affected,done,label,type Task} from '../domain/workflow.ts'
import {openTaskSession} from '../domain/sessionEditor.ts'
import {policy,contractImpact,setContract,projectKey,deliveryReport,type Contract,type Automation} from '../domain/automation.ts'
import {exportSource} from '../platform/persistence'
import './delivery.css'

const sections=['执行流程','项目知识','接口与影响','交付报告'] as const
export function Delivery(){
  const {r}=useApp()
  const [open,setOpen]=useState(false)
  return <>
    <button title="需求设置与交付报告" aria-label="需求设置与交付报告" onClick={()=>setOpen(true)}><Settings2/>{r.autoDeliver?'交付报告':'流程'}</button>
    {open&&createPortal(<Panel close={()=>setOpen(false)}/>,document.body)}
  </>
}
function Panel({close}:{close:()=>void}){
  const {w,r,edit,notify}=useApp()
  const dialog=useRef<HTMLDialogElement>(null)
  const [page,select]=useState<typeof sections[number]>(r.autoDeliver?'交付报告':'执行流程')
  const [config,configure]=useState({...policy(r)})
  const [knowledge,remember]=useState({...w.knowledge})
  const roots=requestScope(r).flatMap(p=>p.root?[{name:p.name,key:projectKey(r,p.root)}]:[])
  const report=deliveryReport(r)
  useEffect(()=>{const el=dialog.current!;el.showModal();return ()=>el.close()},[])
  function save(){
    if(edit(()=>{
      r.automation=config
      const entries=w.knowledge??={}
      for(const {key} of roots){
        if(knowledge[key]?.trim())entries[key]=knowledge[key].trim()
        else delete entries[key]
      }
    }))close()
  }
  return <dialog className="delivery" ref={dialog} onCancel={close} aria-label="需求设置与交付报告">
    <header className="row"><b>{r.title}</b><button aria-label="关闭" title="关闭" onClick={close}><X/></button></header>
    <nav className="row">{sections.map(name=><button key={name} aria-pressed={page===name} onClick={()=>select(name)}>{name}</button>)}</nav>
    <div className="dialogBody">
      {page==='执行流程'&&<>
        <p className="dim">{r.autoDeliver?'按依赖自动开发。当前版本通过独立审查和项目测试后自动验收，全部通过后评审并归档。':'从「执行任务」或「按依赖执行」开始。有代码变更时自动审查，测试通过后由你验收。'}</p>
        <label>代码审查<select className="input" value={config.reviewer} onChange={e=>configure({...config,reviewer:e.target.value as Automation['reviewer']})}>
          <option value="自动">开发 Agent 的独立会话</option><option>Codex</option><option>Claude</option><option value="人工">人工审查</option>
        </select></label>
        <label>审查通过后运行项目测试<input type="checkbox" checked={config.tests} onChange={e=>configure({...config,tests:e.target.checked})}/></label>
        <label>每次执行最多自动修复<select className="input" value={config.repairs} onChange={e=>configure({...config,repairs:Number(e.target.value)})}>
          {[0,1,2,3,4,5].map(n=><option value={n} key={n}>{n?n+' 次':'交给我处理'}</option>)}
        </select></label>
        <p className="dim">修复后重新审查并测试。没有可用测试时，在收件箱登记实际结果。</p>
      </>}
      {page==='项目知识'&&<>
        <p className="dim">同一项目的需求和会话共享这些约定。保存后，从下一轮起自动附带。</p>
        {!roots.length&&<p>关联本地项目后可保存知识。</p>}
        {roots.map(({name,key})=><label className="delivery-text" title={key} key={key}>{name}
          <textarea className="input" rows={4} value={knowledge[key]??''} placeholder="项目约定、常用路径、架构决策" onChange={e=>remember({...knowledge,[key]:e.target.value})}/>
        </label>)}
      </>}
      <section hidden={page!=='接口与影响'}><Interfaces/></section>
      {page==='交付报告'&&<Report report={report} close={close}/>}
    </div>
    <footer className="row">
      <button className="btn" onClick={close}>关闭</button>
      {page==='交付报告'?<button className="primary" onClick={()=>void exportSource(report).catch(e=>notify(String(e)))}>导出报告</button>:
        <button className="primary" onClick={save}>保存流程与知识</button>}
    </footer>
  </dialog>
}
function Report({report,close}:{report:string,close:()=>void}){
  const {w,r,edit,showChanges}=useApp()
  const tasks=r.tasks.filter(t=>t.kind!=='设计')
  const summary=r.flow?.results.archive||r.flow?.results.review
  const visit=(task:Task,changes=false)=>{
    if(edit(()=>openTaskSession(w,w.requests.indexOf(r),task))){
      showChanges(changes?task:undefined)
      close()
    }
  }
  return <section className="delivery-report">
    <div className="row"><b>{tasks.filter(done).length} / {tasks.length} 个执行任务已验收</b>
      {r.gitFlow?.completed==='merged'&&<span className="green">已合并到默认分支</span>}</div>
    {r.gitFlow?.mergeError&&<p className="amber">{r.gitFlow.mergeError}</p>}
    {tasks.map(task=>{
      const repairs=task.qualityLog?.filter(entry=>entry.stage==='修复').length
      return <div className="delivery-task" key={task.id}>
        <button title={'打开 '+label(task)} onClick={()=>visit(task)}>{label(task)}</button>
        <span className={done(task)?'green':'dim'}>v{task.rev} · {task.phase}</span>
        <button className="blue" onClick={()=>visit(task,true)}>变更 {task.changes?.length??0}</button>
        <small title={task.evidence}>{[task.review===task.rev?'审查通过':'',
          task.test===task.rev?(task.run?.rev===task.rev?task.run.runner+' 测试通过':task.evidence):'',
          repairs?'修复 '+repairs+' 次':'',task.changesError||task.reason].filter(Boolean).join(' · ')}</small>
      </div>
    })}
    {summary&&<p>{summary}</p>}
    <details><summary>完整记录</summary><pre>{report}</pre></details>
  </section>
}
function Interfaces(){
  const {r,edit,t}=useApp()
  const tasks=r.tasks.filter(x=>x.kind==='开发')
  const initial=t?.kind==='开发'?t:tasks[0]
  const [value,set]=useState<Contract>({name:'',provider:initial?.id??0,consumers:[],text:''})
  const [error,fail]=useState('')
  const [saved,record]=useState(false)
  function update(next:Contract){set(next);fail('');record(false)}
  const up=tasks.find(task=>task.id===value.provider)
  if(!up)return <p>创建开发任务后可查看依赖影响。</p>
  let scope:Task[]=affected(r,up)
  let issue=''
  try{scope=contractImpact(r,value)}catch(e){issue=(e as Error).message}
  const taskName=(task:Task)=>label(task)+' · '+(task.scopedProject?task.project:'需求项目')
  return <>
    {!!r.contracts?.length&&<div className="delivery-links">{r.contracts.map(c=><button key={c.name} onClick={()=>update({...c})}>{c.name} · T{c.provider} → {c.consumers.map(i=>'T'+i).join('、')}</button>)}</div>}
    <label>提供任务<select className="input" value={value.provider} onChange={e=>update({...value,provider:+e.target.value,consumers:value.consumers.filter(id=>id!==+e.target.value)})}>
      {tasks.map(x=><option key={x.id} value={x.id}>{taskName(x)}</option>)}
    </select></label>
    <label>接口名称<input className="input" value={value.name} onChange={e=>update({...value,name:e.target.value})}/></label>
    <textarea aria-label="接口约定" rows={3} className="input" placeholder="请求、返回字段和兼容规则" value={value.text} onChange={e=>update({...value,text:e.target.value})}/>
    <p>使用任务</p>
    {tasks.filter(x=>x!==up).map(x=><label key={x.id}>{taskName(x)}
      <input type="checkbox" checked={value.consumers.includes(x.id)} onChange={e=>update({...value,consumers:e.target.checked?[...value.consumers,x.id]:value.consumers.filter(id=>id!==x.id)})}/>
    </label>)}
    <p>修订影响 · {scope.length} 个任务 · {scope.filter(done).length} 项验收将失效</p>
    {scope.map(x=><div className="delivery-impact" key={x.id}>
      {taskName(x)} · v{x.rev} · {x.phase}
      <small>{[...new Set([...x.files,...x.changes??[]].map(f=>f.path))].join('、')}</small>
    </div>)}
    <p className="dim">确认后建立任务依赖并更新受影响版本。已有依赖保留。</p>
    <button className="btn" onClick={()=>{
      if(issue){fail(issue);return}
      edit(()=>{try{setContract(r,value);record(true)}catch(e){fail((e as Error).message)}})
    }}>确认接口修订</button>
    {error?<p className="amber">{error}</p>:saved&&<p className="green">接口约定已保存</p>}
  </>
}
