import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

const defaultModel = 'gpt-6.2-sol'
const defaultTimeoutMs = 30 * 60 * 1000
const windows = process.platform === 'win32'

async function exists(file) {
  try {
    await access(file)
    return true
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
    throw error
  }
}

async function codexCommand() {
  if (!windows) return ['codex']

  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    const directory = entry.replace(/^"(.*)"$/, '$1')
    if (!isAbsolute(directory)) continue

    const executable = join(directory, 'codex.exe')
    if (await exists(executable)) return [executable]

    // The official npm shim delegates to this script. Launch it directly so
    // Windows does not reparse the worktree and output paths through cmd.exe.
    const npmEntry = join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    if (await exists(join(directory, 'codex.cmd')) && await exists(npmEntry)) {
      return [process.execPath, npmEntry]
    }
  }
  throw new Error('找不到本机 Codex CLI，请检查安装及 PATH。')
}

export async function stopProcessTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (windows) {
    const killer = spawn('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], {
      stdio: 'ignore', windowsHide: true,
    })
    const [code] = await once(killer, 'close').catch(() => [1])
    if (code !== 0) child.kill('SIGKILL')
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') child.kill('SIGKILL')
    }
  }
}

async function run(command, args, { cwd, prompt, stdout, stderr, signal, timeoutMs }) {
  signal?.throwIfAborted()
  const child = spawn(command, args, {
    cwd, windowsHide: true, detached: !windows, stdio: ['pipe', stdout.fd, stderr.fd],
  })
  const closed = once(child, 'close')
  let interrupted
  let stopping
  const stop = reason => {
    if (stopping) return
    interrupted = reason
    stopping = stopProcessTree(child)
  }
  const abort = () => stop(signal.reason)
  signal?.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(() => stop(new Error(`Codex 执行超时（${timeoutMs} ms）。`)), timeoutMs)
  child.stdin.on('error', error => {
    if (error.code !== 'EPIPE') stop(error)
  })
  child.stdin.end(prompt, 'utf8')

  try {
    const [code, exitSignal] = await closed
    if (stopping) throw interrupted
    if (code !== 0) throw new Error(`Codex CLI 已退出（${exitSignal ?? code}）。`)
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    await stopping
  }
}

export async function ask({ cwd, dir, role, prompt, schema, signal, model = defaultModel, timeoutMs = defaultTimeoutMs }) {
  signal?.throwIfAborted()
  if (!isAbsolute(dir)) throw new Error('Codex 调用记录需要绝对目录路径。')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1) {
    throw new Error('Codex 执行超时必须是有效的正整毫秒数。')
  }
  await mkdir(dir, { recursive: true })
  const schemaPath = join(dir, 'schema.json')
  const replyPath = join(dir, 'reply.json')
  const stderrPath = join(dir, 'stderr.log')
  await writeFile(join(dir, 'prompt.md'), prompt, { flag: 'wx' })
  await writeFile(schemaPath, `${JSON.stringify(schema, null, 2)}\n`, { flag: 'wx' })

  try {
    const [command, ...prefix] = await codexCommand()
    const stdout = await open(join(dir, 'stdout.jsonl'), 'wx')
    try {
      const stderr = await open(stderrPath, 'wx')
      try {
        await run(command, [
          ...prefix, 'exec', '-C', cwd, '-m', model, '-c', 'model_reasoning_effort="medium"',
          '--output-schema', schemaPath, '--output-last-message', replyPath, '--json', '-',
        ], { cwd, prompt, stdout, stderr, signal, timeoutMs })
      } finally {
        await stderr.close()
      }
    } finally {
      await stdout.close()
    }
    const reply = JSON.parse(await readFile(replyPath, 'utf8'))
    if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
      throw new Error('Codex 结构化回复必须为 JSON 对象。')
    }
    return reply
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    throw new Error(`${role}调用失败。${error.message} 记录目录：${dir}`, { cause: error })
  }
}
