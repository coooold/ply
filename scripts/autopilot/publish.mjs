import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,readlinkSync,renameSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {bundleSnapshot} from '../validation/source.mjs'
import {diff,integrate} from './git.mjs'
import {validateRelease} from './release.mjs'

const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true})
const paths=text=>text.split('\0').filter(Boolean)
const json=value=>JSON.stringify(value,null,2)+'\n'
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex')

function tree(cwd,ref) {
  return new Map(paths(git(cwd,'ls-tree','-r','-t','-z',ref)).map(record=>{
    const split=record.indexOf('\t')
    const [mode,,oid]=record.slice(0,split).split(' ')
    return [record.slice(split+1),mode==='040000'?{mode}:{mode,oid}]
  }))
}

function fileStat(path) {
  try {return lstatSync(path)} catch(error) {
    if (error.code!=='ENOENT' && error.code!=='ENOTDIR') throw error
  }
}

function workspace(root,algorithm) {
  return path=>{
    const parts=path.split('/')
    let parent=root
    for (const part of parts.slice(0,-1)) {
      parent=join(parent,part)
      if (!fileStat(parent)?.isDirectory()) return undefined
    }
    const file=join(root,path)
    const stat=fileStat(file)
    if (!stat) return undefined
    if (stat.isDirectory()) return {mode:'040000'}
    if (!stat.isFile() && !stat.isSymbolicLink()) return {mode:'unsupported'}
    const mode=stat.isSymbolicLink()?'120000':stat.mode&0o100?'100755':'100644'
    const bytes=stat.isSymbolicLink()?readlinkSync(file,{encoding:'buffer'}):readFileSync(file)
    const oid=createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
    return {mode,oid}
  }
}

const regular=entry=>['100644','100755'].includes(entry?.mode)
function matches(live,expected) {
  if (process.platform==='win32' && regular(live) && regular(expected)) return live.oid===expected.oid
  return isDeepStrictEqual(live,expected)
}

function workspaceRecord(root,read,target) {
  const names=new Set(paths(git(root,'ls-files','-z','--cached','--others','--exclude-standard')))
  for (const [path,entry] of target) if (entry.mode!=='040000') names.add(path)
  const manifest=[...names].sort().map(path=>[path,read(path)])
  // A directory can replace a tracked file. Its children are listed separately by Git.
  const normalized=entry=>entry?.mode==='040000'?undefined:entry
  return {commit:git(root,'rev-parse','HEAD').trim(),
    changes:paths(git(root,'status','--porcelain=v1','-z','-uall')),
    sha256:sha256(JSON.stringify(manifest)),
    drift:manifest.filter(([path,entry])=>!matches(normalized(entry),normalized(target.get(path))))
      .map(([path])=>path)}
}

function verifyFiles(dir,report,metadata) {
  const names=[...Object.keys(metadata),...report.bundles.map(bundle=>bundle.file)].sort()
  if (!lstatSync(dir).isDirectory() || !isDeepStrictEqual(readdirSync(dir).sort(),names)) {
    throw Error('发布目录的文件清单不完整 '+dir)
  }
  for (const [name,expected] of Object.entries(metadata)) {
    const file=join(dir,name)
    if (!lstatSync(file).isFile() || sha256(readFileSync(file))!==expected) throw Error('发布证据摘要不匹配 '+name)
  }
  for (const bundle of report.bundles) {
    const file=join(dir,bundle.file)
    if (!lstatSync(file).isFile() || !isDeepStrictEqual(bundle,bundleSnapshot(file))) throw Error('发布安装包摘要不匹配 '+bundle.file)
  }
}

function readme(evidence,report) {
  const {request,candidate,workspaceAfter,plan}=evidence
  const drift=workspaceAfter.drift.length
  const automated=evidence.rounds.at(-1)?.automaticAcceptance?.ok
  return ['# Ply2 自动交付','','## 需求','',request,'','## 验收结果','',
    ...evidence.rounds.filter(r=>r.resolution).map(r=>'第 '+r.round+' 轮重新集成。'+r.resolution.description),
    `- 候选提交 \`${candidate.commit}\``,
    automated?`- 自动验收通过。独立用例和 ${report.checks.length} 项交付检查通过，未追加模型复审。`:
      `- 独立审查和验收通过，全量交付检查通过 ${report.checks.length} 项。`,
    ...report.bundles.map(bundle=>`- [${bundle.file}](./${encodeURIComponent(bundle.file)})`),
    '- [交付验证报告](./report.json) · [SHA-256 校验清单](./SHA256SUMS)',
    '- [研发、审查和验收记录](./workflow.json) · [源码补丁](./changes.patch)',
    '',drift?`工作区保留 ${drift} 个与候选不同的文件，路径列在研发记录中。安装包对应上述候选提交。`:
      '已将验收后的源码改动应用到工作区。',
    ...(plan.product?['','## 产品方案','',plan.product,'','## 技术方案','',plan.technical,
      '','## 开发任务','',...plan.tasks.flatMap(task=>[`- 第 ${task.wave} 批 · ${task.goal}`,
        ...(task.verification?[`  - 验收标准 ${task.criteria.join('、')} · ${task.verification}`]:[])]),
      '','## 验收标准','',...plan.criteria.map((criterion,i)=>`${i+1}. ${criterion}`)]:[]),''].join('\n')
}

export function publish(job,base,candidate,result) {
  const {root,state,dir}=job
  const report=validateRelease(candidate.cwd,result.runId,candidate.commit)
  const files=join(candidate.cwd,'artifacts',result.runId)
  const patch=diff(candidate.cwd,base.commit)
  const resolution=state.resolution?.round
  const out=join(root,'artifacts','auto-'+state.id+(resolution?'-r'+resolution:''))
  const journalPath=join(dir,resolution?'publication-r'+resolution+'.json':'publication.json')
  const identity={base:base.commit,commit:candidate.commit,runId:result.runId,patch:sha256(patch)}
  const journal=existsSync(journalPath)?JSON.parse(readFileSync(journalPath,'utf8')):undefined
  if (journal && !isDeepStrictEqual(journal.identity,identity)) throw Error('发布断点属于不同的候选版本')
  const saveJournal=data=>{
    writeFileSync(journalPath+'.tmp',json(data))
    renameSync(journalPath+'.tmp',journalPath)
  }

  // The release always includes the full baseline diff. After a manual merge
  // only integrate subsequent changes (including a restored independent test).
  const read=workspace(root,git(candidate.cwd,'rev-parse','--show-object-format').trim())
  // Persist the preimage before applying the delta. After a crash, even a
  // file reverted to its baseline bytes must stay in the conflict set.
  let parent=journal?.parent??state.resolution?.integrationBase??(resolution?state.done['r'+resolution+'-develop'].commit:base.commit)
  if(!journal?.parent && state.resolution?.recheck){
    const previous=state.resolution.previousPublication
    const file=join(dir,previous?'publication-r'+previous+'.json':'publication.json')
    const prior=state.done['r'+state.resolution.sourceRound+'-candidate'].commit
    const saved=existsSync(file)&&JSON.parse(readFileSync(file,'utf8')).identity
    if(saved?.base===base.commit && saved.commit===prior){
      const applied=tree(candidate.cwd,prior)
      const pathsToCheck=paths(git(candidate.cwd,'diff','--name-only','--no-renames','-z',base.commit,prior,'--'))
      if(pathsToCheck.every(path=>matches(read(path),applied.get(path))))parent=prior
    }
  }
  const before=tree(candidate.cwd,parent)
  const after=tree(candidate.cwd,candidate.commit)
  const changedSince=ref=>paths(git(candidate.cwd,'diff','--name-only','--no-renames','-z',ref,candidate.commit,'--'))
  const changed=[...new Set([...changedSince(base.commit),...(resolution?changedSince(parent):[])])]
  if (process.platform==='win32' && changed.some(path=>{
    const prior=before.get(path)?.mode,next=after.get(path)?.mode
    return regular(after.get(path)) && prior!==next && (prior==='100755' || next==='100755')
  })) throw Error('当前 Windows 工作区无法应用 Git 可执行位的变更')
  const firstMismatch=target=>changed.find(path=>!matches(read(path),target.get(path)))
  const reportBytes=readFileSync(join(files,'report.json'))
  if (!isDeepStrictEqual(JSON.parse(reportBytes),report)) throw Error('准备发布期间交付报告发生变化')
  const sums=report.bundles.map(bundle=>bundle.sha256+'  '+bundle.file+'\n').join('')
  const release={'report.json':reportBytes,'SHA256SUMS':sums,'changes.patch':patch}
  const metadata=Object.fromEntries(Object.entries(release).map(([name,bytes])=>[name,sha256(bytes)]))
  if (existsSync(out)) {
    if (!journal?.metadata) throw Error('交付目录已存在且缺少对应的发布断点 '+out)
    verifyFiles(out,report,{
      ...metadata,'workflow.json':journal.metadata['workflow.json'],'README.md':journal.metadata['README.md']
    })
    const conflict=firstMismatch(after)
    if (conflict) throw Error('已发布的源码改动在工作区发生变化 '+conflict)
    return out
  }

  // Keep a recoverable patch even when the original file has moved on.
  const patchFile=join(dir,'changes.patch')
  writeFileSync(patchFile,patch)
  const pending=firstMismatch(after)
  const needsIntegration=Boolean(pending)
  if (needsIntegration) {
    const conflict=journal?.applied||journal?.metadata?pending:
      changed.find(path=>!matches(read(path),before.get(path))&&!matches(read(path),after.get(path)))??firstMismatch(before)
    if (conflict) throw Error('工作区文件已更改，未应用补丁 '+conflict+'。已保存候选补丁 '+patchFile)
  }

  const tmp=job.temp('verified')
  for (const [name,bytes] of Object.entries(release)) writeFileSync(join(tmp,name),bytes)
  for (const {file} of report.bundles) copyFileSync(join(files,file),join(tmp,file))
  verifyFiles(tmp,report,metadata)
  mkdirSync(dirname(out),{recursive:true})
  const workspaceBefore=journal?.workspaceBefore??workspaceRecord(root,read,before)
  saveJournal({identity,parent,workspaceBefore})

  if (needsIntegration) integrate(root,resolution?diff(candidate.cwd,parent):patch)
  const conflict=firstMismatch(after)
  if (conflict) throw Error('合入后的内容或文件类型与已验收版本不一致 '+conflict)
  saveJournal({identity,parent,workspaceBefore,applied:true})

  const evidence={id:state.id,request:state.request,started:state.started,base:base.original,
    plan:state.done.plan.result,rounds:state.rounds,candidate,delivery:result.runId,
    workspaceBefore,workspaceAfter:workspaceRecord(root,read,after),verified:new Date().toISOString()}
  for (const [name,bytes] of Object.entries({'workflow.json':json(evidence),'README.md':readme(evidence,report)})) {
    writeFileSync(join(tmp,name),bytes)
    metadata[name]=sha256(bytes)
  }
  verifyFiles(tmp,report,metadata)
  saveJournal({identity,parent,workspaceBefore,applied:true,metadata})
  renameSync(tmp,out)
  return out
}
