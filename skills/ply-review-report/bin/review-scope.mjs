#!/usr/bin/env node
// Inventory only. A gate edit is a reading cue, never a verdict.
import {execFileSync} from 'node:child_process'
import {readFileSync,lstatSync} from 'node:fs'
import {resolve} from 'node:path'

const [, ,project='.',target='HEAD']=process.argv
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:64*1024*1024}).trimEnd()
const root=git(resolve(project),'rev-parse','--show-toplevel')
const run=(...args)=>git(root,...args)
const head=run('rev-parse','HEAD')
const revision=run('rev-parse','--verify','--end-of-options',target+'^{commit}')
const base=run('merge-base',revision,head)
console.log(root+' · 基线 '+base+' · 候选 '+head+' + 工作树')
if(target==='HEAD')console.log('仅比较工作树与 HEAD；如有已提交改动，请传入目标分支或基准提交。')
const entries=run('diff','--no-ext-diff','--no-renames','--name-status','-z',base,'--').split('\0')
const added=run('ls-files','--others','--exclude-standard','-z').split('\0').filter(Boolean)
const gate=/\b(?:skip|only|xfail|ignore|assert|expect|validate|allow|enabled|strict|bypass|retry|timeout|return\s+(?:nil|null|true|false))\b/i
function cues(lines){
  let before=0,after=0,seen=0
  for(const line of lines){
    const at=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)
    if(at){before=Number(at[1]);after=Number(at[2]);continue}
    if(!before&&!after)continue
    const sign=line[0]
    if(sign!=='+'&&sign!=='-')continue
    const n=sign==='+'?after++:before++
    const hit=gate.exec(line.slice(1))
    if(hit&&seen++<6)console.log('  '+sign+n+' 复核 '+hit[0])
  }
  if(seen>6)console.log('  另有 '+(seen-6)+' 处，读取完整差异核对')
}
for(let i=0;i+1<entries.length;i+=2){
  const path=entries[i+1]
  console.log(entries[i]+' '+JSON.stringify(path))
  const diff=run('--literal-pathspecs','diff','--no-ext-diff','--no-textconv','--no-renames','-U0',base,'--',path)
  cues(diff.split('\n'))
}
for(const path of added){
  console.log('? '+JSON.stringify(path))
  const file=resolve(root,path),stat=lstatSync(file)
  if(!stat.isFile()||stat.size>1024*1024){console.log('  非普通文件或大文件，请单独查看');continue}
  const raw=readFileSync(file,'utf8')
  if(!raw.includes('\0'))cues(['@@ -0,0 +1',...raw.split('\n').map(line=>'+'+line)])
}
console.log('已跟踪差异 '+Math.floor(entries.length/2)+' 项，未跟踪 '+added.length+' 项。+ 为候选行，- 为原版行。')
