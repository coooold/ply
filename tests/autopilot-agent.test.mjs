import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { ask } from '../scripts/autopilot/agent.mjs'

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
console.log(JSON.stringify({ args, prompt, cwd: process.cwd() }))
console.error('fake CLI diagnostic')
if (prompt === 'failure') process.exit(6)
if (prompt === 'wait') {
  setInterval(() => {}, 1000)
} else {
  fs.writeFileSync(arg('--output-last-message'), prompt === 'invalid' ? '[]' : '{"ok":true}')
}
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

test('passes instructions on stdin and retains the structured response and logs', async t => {
  const options = await fixture(t)
  assert.deepEqual(await ask(options), { ok: true })
  const record = name => readFile(join(options.dir, name), 'utf8')
  assert.equal(await record('prompt.md'), options.prompt)
  assert.deepEqual(JSON.parse(await record('schema.json')), schema)
  assert.deepEqual(JSON.parse(await record('reply.json')), { ok: true })
  assert.match(await record('stderr.log'), /fake CLI diagnostic/)
  const event = JSON.parse(await record('stdout.jsonl'))
  assert.equal(event.prompt, options.prompt)
  assert.equal(await realpath(event.cwd), await realpath(options.cwd))
  assert.deepEqual(event.args, [
    'exec', '-C', options.cwd, '-m', 'gpt-6.2-sol', '-c', 'model_reasoning_effort="medium"',
    '--output-schema', join(options.dir, 'schema.json'),
    '--output-last-message', join(options.dir, 'reply.json'), '--json', '-',
  ])
})

test('reports nonzero exits and invalid structured replies with evidence', async t => {
  const options = await fixture(t)
  const dir = join(options.dir, 'failed')
  await assert.rejects(ask({ ...options, dir, prompt: 'failure' }), error => {
    return error.message.includes(dir) && /已退出（6）/.test(error.message)
  })
  assert.match(await readFile(join(dir, 'stderr.log'), 'utf8'), /fake CLI diagnostic/)
  await assert.rejects(ask({ ...options, dir: join(options.dir, 'invalid'), prompt: 'invalid' }), /必须为 JSON 对象/)
})

test('cancels an active call and preserves the original cancellation reason', async t => {
  const options = await fixture(t)
  const controller = new AbortController()
  const reason = new Error('停止审查')
  const rejected = assert.rejects(
    ask({ ...options, prompt: 'wait', signal: controller.signal, timeoutMs: 5_000 }),
    error => error === reason,
  )
  const log = join(options.dir, 'stdout.jsonl')
  for (let attempt = 0; attempt < 100; attempt++) {
    const contents = await readFile(log, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return ''
      throw error
    })
    if (contents) break
    await delay(20)
  }
  controller.abort(reason)
  await rejected
  assert.match(await readFile(log, 'utf8'), /"prompt":"wait"/)
})

test('terminates calls that exceed their timeout', async t => {
  const options = await fixture(t)
  await assert.rejects(ask({ ...options, prompt: 'wait', timeoutMs: 150 }), /执行超时（150 ms）/)
})
