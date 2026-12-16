import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { runInNewContext } from 'node:vm'
import testConfig from '../src-tauri/tauri.test.json' with { type: 'json' }
import { isolatedPaths } from '../scripts/isolated.mjs'

const index = '<!doctype html><body><p>before</p></body>'
const runner = new URL('../scripts/isolated.mjs', import.meta.url).href
let root
let first
let address

function start(name) {
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { launch } from ${JSON.stringify(runner)}; await launch(process.argv[1], process.argv[2])`, name, root],
  { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  return {
    child,
    close: once(child, 'close').then(([code]) => ({ code, stdout, stderr })),
    get stdout() { return stdout }
  }
}

before(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ply-isolated-dev-')))
  const files = {
    'node_modules/mermaid/dist/mermaid.min.js': '',
    'package-lock.json': '{"packages":{}}',
    'skills/pstack/LICENSE': 'fixture',
    'index.html': index,
    'src/main.tsx': 'console.log("fixture")',
    'src/searchWorker.ts': '',
    'src-tauri/tauri.conf.json': '{"app":{"windows":[]}}',
    'node_modules/@tauri-apps/cli/tauri.js': String.raw`
      const fs = require('node:fs')
      fs.appendFileSync('spawned.txt', 'one\n')
      const stop = () => { if (fs.existsSync('stop')) watcher.close() }
      const watcher = fs.watch('.', stop)
      console.log('fixture ready')
      stop()`
  }
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, contents)
  }
  first = start('default')
  for await (const _ of first.child.stdout.iterator({ destroyOnReturn: false })) {
    const url = first.stdout.match(/开发地址 (http:\/\/127\.0\.0\.1:\d+)\n/u)?.[1]
    if (url && first.stdout.includes('fixture ready')) {
      address = url
      return
    }
  }
  throw Error((await first.close).stderr || '实例未报告开发地址')
}, { timeout: 10_000 })

after(async () => {
  try {
    if (first?.child.exitCode === null) {
      await writeFile(join(root, 'stop'), '')
      const result = await first.close
      assert.equal(result.code, 0, result.stderr)
      await assert.rejects(readFile(join(isolatedPaths(root, 'default').directory, 'running.lock')), { code: 'ENOENT' })
    }
  } finally {
    if (root) await rm(root, { force: true, recursive: true })
  }
}, { timeout: 10_000 })

test('同一工作树的同名调用复用开发地址，不重新启动 Tauri', async () => {
  const { directory } = isolatedPaths(root, 'default')
  const config = JSON.parse(await readFile(join(directory, 'tauri.dev.json'), 'utf8'))
  assert.notEqual(config.identifier, testConfig.identifier)
  assert.equal(config.app.appDirectoriesOverride.data, join(directory, 'data'))
  assert.deepEqual(config.bundle.icon, testConfig.bundle.icon)
  const next = await start('default').close
  assert.equal(next.code, 0, next.stderr)
  assert.match(next.stdout, /复用隔离实例 default/u)
  assert.ok(next.stdout.includes(address))
  assert.equal(await readFile(join(root, 'spawned.txt'), 'utf8'), 'one\n')
})

test('存活的 PID 和可访问的开发地址不足以复用另一实例的锁', async () => {
  const { directory } = isolatedPaths(root, 'expired')
  await mkdir(directory)
  const lock = join(directory, 'running.lock')
  const activeLock = await readFile(join(isolatedPaths(root, 'default').directory, 'running.lock'), 'utf8')
  const [owner, metadata] = activeLock.split('\n')
  const stale = `${owner}\n${JSON.stringify({ ...JSON.parse(metadata), token: '11111111-1111-4111-8111-111111111111' })}\n`
  await writeFile(lock, stale)
  const next = await start('expired').close
  assert.equal(next.code, 1)
  assert.match(next.stderr, /无法核验开发服务器/u)
  assert.equal(await readFile(lock, 'utf8'), stale)
})

test('HTML 变化通过开发服务器通知已打开的页面刷新', { timeout: 10_000 }, async t => {
  const abort = new AbortController()
  const signal = AbortSignal.any([abort.signal, t.signal])
  let reloaded = false
  let events
  try {
    const html = await (await fetch(address)).text()
    const src = html.match(/<script src="([^"]+)"/u)?.[1]
    assert.ok(src)
    const script = await (await fetch(new URL(src, address))).text()
    runInNewContext(script, {
      EventSource: class {
        constructor(path) { this.url = new URL(path, address) }
        addEventListener(type, onChange) {
          events = fetch(this.url, { signal, headers: { accept: 'text/event-stream' } }).then(async response => {
            assert.equal(response.headers.get('content-type'), 'text/event-stream')
            let result = ''
            // The server flushes its SSE handshake before the watched edit.
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
            const initial = await reader.read()
            result += initial.value ?? ''
            await writeFile(join(root, 'index.html'), index.replace('before', 'after'))
            while (!result.includes(`event: ${type}\n`)) {
              const chunk = await reader.read()
              if (chunk.done) break
              result += chunk.value
            }
            if (result.includes(`event: ${type}\n`)) onChange()
          })
        }
      },
      location: { reload() { reloaded = true } }
    })
    assert.ok(events)
    await events
    assert.equal(reloaded, true)
    assert.match(await (await fetch(address)).text(), /<p>after<\/p>/u)
  } finally {
    abort.abort()
  }
})
