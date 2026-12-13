import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import test from 'node:test'
import { ask } from '../scripts/autopilot/agent.mjs'
import { channel,publishDesign } from '../scripts/autopilot/channel.mjs'

const schema = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  required: ['ok'],
  additionalProperties: false,
}

const fakeCLI = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const arg = name => args[args.indexOf(name) + 1]
const prompt = fs.readFileSync(0, 'utf8')
if (prompt.includes('channel-test')) {
  for (const type of ['item.started','item.completed']) console.log(JSON.stringify({type,item:{
    id:'cmd',type:'command_execution',command:'node fixture',exit_code:type==='item.completed'?7:null,
    status:type==='item.completed'?'failed':'in_progress'
  }}))
}
fs.writeFileSync(arg('--output-last-message'), '{"ok":true}')
`

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ply2-agent % PATH & '))
  const path = process.env.PATH
  t.after(async () => {
    process.env.PATH = path
    await rm(root, { recursive: true, force: true })
  })
  const bin = join(root, 'bin')
  const cwd = join(root, 'worktree')
  await mkdir(cwd)
  if (process.platform === 'win32') {
    const entry = join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    await mkdir(dirname(entry), { recursive: true })
    await writeFile(join(bin, 'codex.cmd'), '@exit /b 12\r\n')
    await writeFile(entry, fakeCLI)
  } else {
    await mkdir(bin)
    await writeFile(join(bin, 'codex'), fakeCLI, { mode: 0o755 })
  }
  process.env.PATH = `${bin}${delimiter}${path}`
  return { cwd, role: '独立审查', dir: join(root, 'evidence'), prompt: '需求 & %\n第二行', schema }
}

test('project Chat preserves command failure independently of a successful provider reply',async t=>{
  const options=await fixture(t)
  const root=dirname(options.cwd)
  const job={root,state:{id:'ab01234567',request:'拖宽分栏'}}
  const chat=channel(job,options.cwd,options.dir,'product','channel-test')
  const answer=chat.reply(await ask({...options,prompt:chat.body,onAction:chat.onAction}))
  const folder=join(root,'.ply2/auto',job.state.id)
  assert.deepEqual(answer,{ok:true})
  await assert.rejects(readFile(join(folder,'product.json')),{code:'ENOENT'})
  publishDesign(job,'product',{result:answer})
  assert.deepEqual(JSON.parse(await readFile(join(folder,'product.json'),'utf8')),answer)
  assert.match(await readFile(join(options.cwd,'.ply2/auto',job.state.id,'evidence/input.md'),'utf8'),/拖宽分栏\nchannel-test/)
  const lines=(await readFile(join(folder,'chat.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(lines.map(x=>x.type),['start','item.started','item.completed','reply'])
  assert.equal(lines[2].content.exit,7)
  assert.equal(lines[2].content.status,'failed')
  assert.deepEqual(JSON.parse(await readFile(join(root,lines[3].content.file),'utf8')),answer)
  const next=channel(job,options.cwd,join(root,'second'),'technical','继续')
  assert.ok(next.body.includes('.ply2/auto/'+job.state.id+'/product.json'))
  assert.deepEqual(JSON.parse(await readFile(join(options.cwd,'.ply2/auto',job.state.id,'product.json'),'utf8')),answer)
  job.state.done={product:{result:answer}}
  publishDesign(job,'plan',{result:{tasks:['old']}})
  const review=channel(job,options.cwd,join(root,'third'),'review','重新拆解')
  assert.doesNotMatch(review.body,/plan\.json/)
  await assert.rejects(readFile(join(options.cwd,'.ply2/auto',job.state.id,'plan.json')),{code:'ENOENT'})
  job.state.done.plan={result:{criteria:['拖动时即时更新']}}
  channel(job,options.cwd,join(root,'fourth'),'review','接续')
  assert.deepEqual(JSON.parse(await readFile(join(options.cwd,'.ply2/auto',job.state.id,'plan.json'),'utf8')),
    job.state.done.plan.result)
})
