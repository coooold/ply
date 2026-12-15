import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { readFileSync, writeSync } from 'node:fs'
import { stat, mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

const defaultModel = 'gpt-6.2-sol'
export const reviewModel = 'gpt-6.3-astra'
const codexReviewer = new URL('../../native/src/agent/review.toml',import.meta.url)
const defaultTimeoutMs = 30 * 60 * 1000
const windows = process.platform === 'win32'

async function candidateFile(file) {
  try {
    const info=await stat(file)
    return info.isFile() && (windows || (info.mode & 0o111)!==0)
  } catch (error) {
    if (['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code)) return false
    throw error
  }
}

export async function codexCommand(search=process.env.PATH, home=process.env.HOME) {
  const directories=absoluteSearchPath(search)
  for (const directory of directories) {
    if(!windows){
      const file=join(directory,'codex')
      if(await candidateFile(file))return [file]
      continue
    }
    const executable = join(directory, 'codex.exe')
    if (await candidateFile(executable)) return [executable]

    if (!await candidateFile(join(directory, 'codex.cmd'))) continue
    // Match the desktop resolver's nested, hoisted and legacy npm layouts.
    const modules=join(directory,'node_modules')
    const pkg=join(modules,'@openai','codex')
    const target={x64:'x86_64',arm64:'aarch64'}[process.arch]
    const platform=join('@openai','codex-win32-'+process.arch)
    if(target) for(const base of [join(pkg,'node_modules',platform),join(modules,platform),pkg]){
      const binary=join(base,'vendor',target+'-pc-windows-msvc','bin','codex.exe')
      if(await candidateFile(binary))return [binary]
    }
    const npmEntry=join(pkg,'bin','codex.js')
    if(await candidateFile(npmEntry)){
      for(const base of [directory,...directories]){
        const node=join(base,'node.exe')
        if(await candidateFile(node))return [node,npmEntry]
      }
    }
  }
  if (process.platform === 'darwin' && home && isAbsolute(home)) {
    const file = join(home, runtime.codexMacosFallbackDir, 'codex')
    if (await candidateFile(file)) return [file]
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

// Desktop's registered core belongs to its parent process. A standalone CLI
// has no connection to its provisioning service. Preserve the CLI's own policy.
const runtime=JSON.parse(readFileSync(new URL('../../native/src/agent/runtime.json',import.meta.url),'utf8'))
function absoluteSearchPath(search=''){
  if(!windows)return search.split(delimiter).filter(isAbsolute)
  // Match std::env::split_paths for quoted Windows entries containing ';'.
  const paths=[]
  let current='',quoted=false
  for(const ch of search){
    if(ch==='"')quoted=!quoted
    else if(ch===';'&&!quoted){paths.push(current);current=''}
    else current+=ch
  }
  return [...paths,current].filter(isAbsolute)
}
export function agentEnvironment(source=process.env) {
  const env={...source}
  for(const key of Object.keys(env)) if(runtime.processLocal.includes(key.toUpperCase())) delete env[key]
  for(const key of Object.keys(env)) if(key.toUpperCase()==='PATH')
    env[key]=absoluteSearchPath(env[key]).map(p=>windows&&p.includes(';')?'"'+p+'"':p).join(delimiter)
  if(windows) env.NoDefaultCurrentDirectoryInExePath='1'
  return env
}

async function run(command, args, { cwd, prompt, stdout, stderr, signal, timeoutMs, onAction }) {
  signal?.throwIfAborted()
  const child = spawn(command, args, {
    cwd, env:agentEnvironment(), windowsHide: true, detached: !windows, stdio: ['pipe', 'pipe', stderr.fd],
  })
  let logError
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  lines.on('line',line=>{
    try {
      writeSync(stdout.fd,line+'\n')
      if (!onAction) return
      let event
      try {event=JSON.parse(line)} catch {return}
      if(event.item && event.item.type!=='reasoning') onAction(event)
    } catch(error){logError??=error}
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
    if(logError) throw logError
    if (stopping) throw interrupted
    if (code !== 0) throw new Error(`Codex CLI 已退出（${exitSignal ?? code}）。`)
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    await stopping
  }
}

function codexTurnOptions(role,model,reviewerPath){
  if(role!=='review')return ['-m',model,'-c','model_reasoning_effort="medium"']
  return ['-m',reviewModel,'-c','model_reasoning_effort="high"','--enable','multi_agent_v2',
    '-c','agents.ply_cr_reviewer.description="独立代码评审：沿真实调用链核对变更、证据和回归"',
    '-c','agents.ply_cr_reviewer.config_file='+JSON.stringify(reviewerPath)]
}

export async function ask({ cwd, dir, role, prompt, schema, signal, onAction, model = defaultModel, timeoutMs = defaultTimeoutMs }) {
  signal?.throwIfAborted()
  if (!isAbsolute(dir)) throw new Error('Codex 调用记录需要绝对目录路径。')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1) {
    throw new Error('Codex 执行超时必须是有效的正整毫秒数。')
  }
  await mkdir(dir, { recursive: true })
  const schemaPath = join(dir, 'schema.json')
  const replyPath = join(dir, 'reply.json')
  const stderrPath = join(dir, 'stderr.log')
  const reviewerPath = join(dir, 'ply-cr-reviewer.toml')
  await writeFile(join(dir, 'prompt.md'), prompt, { flag: 'wx' })
  await writeFile(schemaPath, `${JSON.stringify(schema, null, 2)}\n`, { flag: 'wx' })
  if(role==='review')await writeFile(reviewerPath,await readFile(codexReviewer),{flag:'wx'})

  try {
    const [command, ...prefix] = await codexCommand()
    const stdout = await open(join(dir, 'stdout.jsonl'), 'wx')
    try {
      const stderr = await open(stderrPath, 'wx')
      try {
        await run(command, [
          ...prefix, 'exec', '-C', cwd, '--sandbox', runtime.codexSandbox, ...codexTurnOptions(role,model,reviewerPath),
          '--output-schema', schemaPath, '--output-last-message', replyPath, '--json', '-',
        ], { cwd, prompt, stdout, stderr, signal, timeoutMs, onAction })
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
