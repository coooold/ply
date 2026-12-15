import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {ask} from './agent.mjs'
import {channel} from './channel.mjs'
import {recordHarness} from './harness.mjs'

// Exercise the actual agent, not just the shell used to launch the CLI.
export async function probeAgent(root){
  const id=randomUUID().replaceAll('-','').slice(0,10)
  const request='通过项目交接文件验证 Agent 原生命令执行、失败退出码和写入回执'
  const job={root,state:{id,request}}
  const parent=join(root,'.cache','agent-probes')
  mkdirSync(parent,{recursive:true})
  const cwd=mkdtempSync(join(parent,'ply chat-'))
  execFileSync('git',['init','-q'],{cwd})
  const marker=randomUUID()
  const dir=join(parent,id)
  const chat=channel(job,cwd,dir,'probe',[
    '这是独立的真实命令测试。在当前目录按顺序分别执行以下两条命令。',
    process.platform==='win32'?'node -e "process.exit(7)"; exit $LASTEXITCODE':'node -e "process.exit(7)"',
    'node probe.cjs',
    '第一条预期退出 7，第二条应打印随机值。将第二条的输出原样填入 marker。'
  ].join('\n'))
  writeFileSync(join(cwd,'probe.cjs'),"const fs=require('node:fs'); const value=fs.readFileSync('.ply/nonce','utf8'); fs.writeFileSync('.ply/receipt',value); process.stdout.write(value)")
  writeFileSync(join(cwd,'.ply','nonce'),marker)
  const codes=[]
  try{
    const {prompt}=recordHarness(dir,'probe',chat.body)
    const reply=await ask({cwd,dir,role:'probe',prompt,timeoutMs:180000,
      schema:{type:'object',properties:{marker:{type:'string'}},required:['marker'],additionalProperties:false},
      onAction(event){
        chat.onAction(event)
        if(event.type==='item.completed'&&event.item.type==='command_execution')codes.push(event.item.exit_code)
      }})
    chat.reply(reply)
    if(!codes.includes(7)||!codes.includes(0)||reply.marker.trimEnd()!==marker||
        readFileSync(join(cwd,'.ply','receipt'),'utf8')!==marker)
      throw Error('命令退出码、工作区回执或 Chat 回复不符')
    return '真实命令与回执一致 · .ply/auto/'+id+'/chat.jsonl'
  }catch(error){
    chat.error(error.message)
    throw Error(error.message+' · .ply/auto/'+id+'/chat.jsonl')
  }
}
