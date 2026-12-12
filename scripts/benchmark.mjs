import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {access, cp, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, dirname, join, relative, resolve, sep} from 'node:path'
import {performance} from 'node:perf_hooks'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {parseArgs, promisify} from 'node:util'
import {tasks} from '../benchmarks/tasks.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const reports = join(root, 'artifacts', 'benchmarks')
const runNode = promisify(execFile)
const application = ['src', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json']
const harness = ['tests', 'scripts', 'skills', 'benchmarks']
const checkout = [...application, ...harness, 'native', 'src-tauri', '.agents', 'docs', '.gitignore', 'AGENTS.md', 'ARCHITECTURE.md', 'README.md']
const skip = new Set(['.git', '.cache', 'dist', 'target', 'node_modules', 'artifacts', 'gen'])
const stamp = () => new Date().toISOString()

export function introduceDefect(source, task) {
  const windowsOriginal = task.original.replaceAll('\n', '\r\n')
  const useWindows = windowsOriginal !== task.original && source.includes(windowsOriginal)
  if (useWindows && source.includes(task.original)) throw Error('找不到唯一的评测基线代码 · ' + task.file)
  const original = useWindows ? windowsOriginal : task.original
  const newline = useWindows || (!task.original.includes('\n') && source.includes('\r\n')) ? '\r\n' : '\n'
  const index = source.indexOf(original)
  if (index < 0 || index !== source.lastIndexOf(original)) {
    throw Error('找不到唯一的评测基线代码 · ' + task.file)
  }
  return source.slice(0, index) + task.broken.replaceAll('\n', newline) + source.slice(index + original.length)
}

async function copyEntries(source, target, entries) {
  await mkdir(target, {recursive: true})
  await Promise.all(entries.map(entry => cp(join(source, entry), join(target, entry), {
    recursive: true,
    filter: path => !relative(source, path).split(sep).some(part => skip.has(part))
  })))
}

async function linkDependencies(folder) {
  const modules = join(root, 'node_modules')
  await access(modules)
  await symlink(modules, join(folder, 'node_modules'), 'junction')
}

async function deleteTemporary(folder, parent) {
  const target = await realpath(folder)
  if (dirname(target) !== await realpath(parent) || !basename(target).startsWith('ply2-bench-')) {
    throw Error('临时评测目录路径无效 · ' + target)
  }
  await rm(target, {recursive: true, force: true})
}

async function modify(folder, task) {
  const path = join(folder, task.file)
  const baseline = await readFile(path, 'utf8')
  const faulty = introduceDefect(baseline, task)
  await writeFile(path, faulty)
  return {
    clean: createHash('sha256').update(baseline).digest('hex'),
    initial: createHash('sha256').update(faulty).digest('hex')
  }
}

async function execute(folder, args) {
  const start = performance.now()
  const env = {...process.env}
  delete env.PLY2_INJECT_CONFLICT
  delete env.PLY2_EVIDENCE
  delete env.PLY2_DIST
  try {
    const {stdout, stderr} = await runNode(process.execPath, args, {cwd: folder, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024})
    return {exitCode: 0, durationMs: Math.round(performance.now() - start), output: stdout + stderr}
  } catch (error) {
    if (typeof error.code !== 'number' && !error.killed) throw error
    return {exitCode: error.code ?? 1, durationMs: Math.round(performance.now() - start),
      output: (error.stdout ?? '') + (error.stderr ?? '') + (error.killed ? '\n命令超时或被停止\n' : '')}
  }
}

async function verify(folder, task) {
  const buildArgs = ['scripts/build.mjs']
  const build = task.build ? await execute(folder, buildArgs) : undefined
  if (build?.exitCode) return {phase: 'build', ...build}
  const result = await execute(folder, task.check)
  return {
    ...result, phase: 'acceptance',
    durationMs: (build?.durationMs ?? 0) + result.durationMs,
    output: (build ? '$ node ' + buildArgs.join(' ') + '\n' + build.output : '') +
      '$ node ' + task.check.join(' ') + '\n' + result.output
  }
}

function reportFile(id) {
  if (!/^ply2-bench-E0[1-7]-[\w-]+$/u.test(id ?? '')) throw Error('请使用 prepare 返回的尝试编号。')
  return join(reports, id + '.json')
}

async function load(id) {
  return JSON.parse(await readFile(reportFile(id), 'utf8'))
}

async function save(record) {
  const file = reportFile(record.id)
  const temporary = file + '.' + process.pid + '.tmp'
  await writeFile(temporary, JSON.stringify(record, null, 2) + '\n')
  await rename(temporary, file)
}

async function update(id, action) {
  const path = reportFile(id) + '.lock'
  const lock = await open(path, 'wx').catch(error => {
    if (error.code !== 'EEXIST') throw error
    throw Error('此尝试正在验收或登记 · ' + id)
  })
  try {
    const record = await load(id)
    const result = await action(record)
    await save(record)
    return result
  } finally {
    await lock.close()
    await unlink(path)
  }
}

const taskById = id => {
  if (!Object.hasOwn(tasks, id)) throw Error('未知评测任务 · ' + (id ?? '未指定'))
  return tasks[id]
}

async function prepare(id, {model, from}) {
  const task = taskById(id)
  const previous = from ? await load(from) : undefined
  if (previous && previous.task !== id) throw Error('恢复基线时必须选择原评测任务。')
  const directory = await mkdtemp(join(tmpdir(), 'ply2-bench-' + id + '-'))
  const baseline = join(directory, 'initial')
  const workspace = join(directory, 'workspace')
  try {
    await copyEntries(previous?.initial ?? root, baseline, checkout)
    const hashes = previous?.hashes ?? await modify(baseline, task)
    const initial = createHash('sha256').update(await readFile(join(baseline, task.file))).digest('hex')
    if (initial !== hashes.initial) throw Error('已保存的初始快照中，缺陷文件内容发生了变化。')
    await copyEntries(baseline, workspace, checkout)
    await linkDependencies(workspace)
    await writeFile(join(workspace, 'TASK.md'), '# ' + task.title + '\n\n' + task.request + '\n')
    // This is a disposable copy. Establish a baseline for normal changed-file
    // checks without touching the developer's index or their repository.
    const git = (...args)=>runNode('git',args,{cwd:workspace})
    await git('init','-q','-b','main','--template=')
    await git('config','core.autocrlf','false')
    await git('add','--',...checkout,'TASK.md')
    await git('-c','user.name=Ply2 benchmark','-c','user.email=benchmark@example.invalid',
      'commit','--no-gpg-sign','-qm','Coding benchmark starting point')
    const record = {
      id: basename(directory), task: id, model: model?.trim() || null, startedAt: stamp(),
      initial: baseline, workspace, hashes, acceptances: [],
      reported: {interventions: null, cost: null, reopened: null}
    }
    await mkdir(reports, {recursive: true})
    await save(record)
    console.log('尝试 ' + record.id + '\n工作目录 ' + workspace + '\n任务说明 ' + join(workspace, 'TASK.md'))
  } catch (error) {
    await deleteTemporary(directory, tmpdir())
    throw error
  }
}

async function accept(id) {
  return update(id, async record => {
    const task = taskById(record.task)
    const folder = await mkdtemp(join(tmpdir(), 'ply2-bench-evaluate-'))
    try {
      await copyEntries(record.initial, folder, harness)
      await copyEntries(record.workspace, folder, application)
      await linkDependencies(folder)
      await mkdir(join(folder, '.cache'), {recursive: true})
      const {phase, exitCode, durationMs, output} = await verify(folder, task)
      const finishedAt = stamp()
      const log = join(reports, record.id + '.acceptance-' + (record.acceptances.length + 1) + '.log')
      await writeFile(log, output)
      const passed = exitCode === 0
      record.acceptances.push({passed, phase, finishedAt, durationMs, log})
      console.log(output.trimEnd())
      console.log((passed ? '通过' : '失败') + ' · ' + record.task + ' · ' + durationMs + ' 毫秒\n日志 ' + log)
      return passed
    } finally {
      await deleteTemporary(folder, tmpdir())
    }
  })
}

function number(value, label, integer = false) {
  const parsed = Number(value)
  if (!value.trim() || !Number.isFinite(parsed) || parsed < 0 || (integer && !Number.isSafeInteger(parsed))) {
    throw Error(label + '须填写非负' + (integer ? '整数。' : '数字。'))
  }
  return parsed
}

async function recordMetrics(id, {interventions, cost, currency, reopened}) {
  if (interventions === undefined && cost === undefined && reopened === undefined) throw Error('请提供要登记的指标。')
  if ((currency === undefined) !== (cost === undefined) || (currency !== undefined && !/^[A-Z]{3}$/u.test(currency))) {
    throw Error('成本金额与三字母货币代码须一起填写，例如 --cost 0.30 --currency CNY。')
  }
  await update(id, ({reported}) => {
    if (interventions !== undefined) reported.interventions = number(interventions, '人工介入次数', true)
    if (cost !== undefined) reported.cost = {amount: number(cost, '成本'), currency}
    if (reopened !== undefined) reported.reopened = number(reopened, '验收后人工重开次数', true)
  })
}

export function measuredMetrics({acceptances, startedAt}) {
  const first = acceptances[0]
  const firstPass = acceptances.find(item => item.passed)
  const rechecked = acceptances.slice(acceptances.indexOf(firstPass) + 1)
  return {
    firstPass: first?.passed ?? null,
    firstAcceptanceMs: first ? Date.parse(first.finishedAt) - Date.parse(startedAt) : null,
    firstSuccessMs: firstPass ? Date.parse(firstPass.finishedAt) - Date.parse(startedAt) : null,
    measuredReopens: firstPass && rechecked.length ?
      acceptances.filter((item, index) => !item.passed && acceptances[index - 1]?.passed).length : null
  }
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
}

export function compare(records) {
  const rows = records.map(record => ({...record, measured: measuredMetrics(record)}))
  const groups = Map.groupBy(rows, row => row.model)
  const models = [...groups].map(([model, runs]) => {
    const first = runs.filter(run => run.measured.firstPass !== null)
    const times = runs.map(run => run.measured.firstSuccessMs).filter(value => value !== null)
    const human = runs.map(run => run.reported.interventions).filter(value => value !== null)
    const reopens = runs.map(run => run.measured.measuredReopens).filter(value => value !== null)
    const costs = Map.groupBy(runs.map(run => run.reported.cost).filter(Boolean), cost => cost.currency)
    return {model, attempts: runs.length, firstPassed: first.filter(run => run.measured.firstPass).length,
      firstChecked: first.length, meanSuccessMs: mean(times), successCount: times.length,
      meanInterventions: mean(human), reportedCount: human.length,
      measuredReopens: reopens.length ? reopens.reduce((sum, value) => sum + value, 0) : null,
      recheckedCount: reopens.length,
      costs: [...costs].map(([currency, values]) => ({currency, mean: mean(values.map(c => c.amount)), count: values.length}))}
  })
  return {rows, models}
}

const shown = value => value ?? '未知'
const seconds = time => time === null ? '未知' : (time / 1000).toFixed(1) + ' 秒'

async function summary(json) {
  const entries = await readdir(reports).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  const files = entries.filter(name => name.endsWith('.json'))
  const result = compare(await Promise.all(files.map(name => load(basename(name, '.json')))))
  if (json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (!result.rows.length) {
    console.log('暂无评测尝试。')
    return
  }
  console.table(result.rows.map(({id, task, model, measured, reported}) => ({
    '尝试': id, '任务': task, '模型': shown(model),
    '首次验收': measured.firstPass === null ? '未知' : measured.firstPass ? '通过' : '失败',
    '到首次验收': seconds(measured.firstAcceptanceMs), '到首次通过': seconds(measured.firstSuccessMs),
    '人工介入（填报）': shown(reported.interventions),
    '成本（填报）': reported.cost ? reported.cost.amount + ' ' + reported.cost.currency : '未知',
    '重开（验收实测）': shown(measured.measuredReopens), '重开（填报）': shown(reported.reopened)
  })))
  console.table(result.models.map(model => ({
    '模型': shown(model.model), '尝试': model.attempts,
    '首次通过/已验收': model.firstChecked ? model.firstPassed + '/' + model.firstChecked : '未知',
    '平均通过耗时': seconds(model.meanSuccessMs), '通过样本': model.successCount,
    '平均人工介入': model.meanInterventions === null ? '未知' : model.meanInterventions.toFixed(2),
    '人工数据样本': model.reportedCount,
    '重开次数（验收实测）': shown(model.measuredReopens), '复验样本': model.recheckedCount,
    '平均成本（填报）': model.costs.map(cost => cost.mean.toFixed(2) + ' ' + cost.currency + '（' + cost.count + ' 次）').join(' / ') || '未知'
  })))
}

async function selfCheck(id) {
  const selected = id === 'all' || id === undefined ? Object.keys(tasks) : [id]
  for (const key of selected) taskById(key)
  const folder = await mkdtemp(join(tmpdir(), 'ply2-bench-self-check-'))
  try {
    await copyEntries(root, folder, [...application, ...harness])
    await linkDependencies(folder)
    await mkdir(join(folder, '.cache'), {recursive: true})
    let ok = true
    for (const key of selected) {
      const task = tasks[key]
      const file = join(folder, task.file)
      const original = await readFile(file, 'utf8')
      const clean = await verify(folder, task)
      try {
        await modify(folder, task)
        const flawed = await verify(folder, task)
        const passed = clean.exitCode === 0 && flawed.exitCode !== 0 &&
          flawed.phase === 'acceptance' && task.failure.test(flawed.output)
        console.log(key + ' ' + task.title + ' · ' + (passed ? '正常版通过，缺陷版被验收识别' : '对照失败'))
        if (!passed) console.error('正常版\n' + clean.output + '\n缺陷版\n' + flawed.output)
        ok &&= passed
      } finally {
        await writeFile(file, original)
      }
    }
    return ok
  } finally {
    await deleteTemporary(folder, tmpdir())
  }
}

async function main(argv) {
  const {positionals: [command, id], values} = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      model: {type: 'string'}, from: {type: 'string'}, interventions: {type: 'string'}, cost: {type: 'string'},
      currency: {type: 'string'}, reopened: {type: 'string'}, json: {type: 'boolean'}
    }
  })
  switch (command) {
    case 'list':
      for (const [key, task] of Object.entries(tasks)) console.log(key + ' ' + task.title + '\n  ' + task.request)
      break
    case 'prepare': await prepare(id, values); break
    case 'accept': if (!await accept(id)) process.exitCode = 1; break
    case 'record': await recordMetrics(id, values); break
    case 'summary': await summary(values.json); break
    case 'self-check': if (!await selfCheck(id)) process.exitCode = 1; break
    case undefined:
    case 'help': console.log('list | prepare E01 [--model <模型>] [--from <尝试>] | accept <尝试> | record <尝试> [--interventions <次数>] [--cost <金额> --currency <货币>] [--reopened <次数>] | summary [--json] | self-check [all|E01]'); break
    default: throw Error('未知命令 · ' + command)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
