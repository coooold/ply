import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {browserSuites} from '../scripts/validation/suites.mjs'
import {scenarios} from './scenarios/index.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const verify = fileURLToPath(new URL('../scripts/verify.mjs', import.meta.url))
const targets = ['check', 'changed', 'editor', 'requirements', 'workspace', 'native',
  'smoke', 'ui', 'scenarios', 'all']
const scenarioIds = Object.keys(scenarios)
const scenarioAlias = 'save-conflict'

function runVerify(args, {cwd = root, nodeArgs = []} = {}) {
  return spawnSync(process.execPath, [...nodeArgs, verify, ...args], {
    cwd, encoding: 'utf8', timeout: 20_000, windowsHide: true
  })
}

function successfulOutput(result) {
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout
}

function assertList(stdout, expected) {
  const value = JSON.parse(stdout)
  assert.ok(value && typeof value === 'object' && !Array.isArray(value))
  assert.deepEqual(Object.keys(value).sort(), ['scenarios', 'targets', 'ui'])
  for (const [key, entries] of Object.entries(expected)) {
    assert.ok(Array.isArray(value[key]), key)
    assert.ok(value[key].every(entry => typeof entry === 'string'), key)
    assert.equal(new Set(value[key]).size, value[key].length, `${key} 含重复项`)
    assert.deepEqual([...value[key]].sort(), [...new Set(entries)].sort(), key)
  }
}

function chineseList(ui) {
  return '验证范围  check  changed [--base REF]  editor  requirements  workspace  native  smoke  ui  scenarios  all\n'
    + 'npm run verify -- ui/<名称>\n  ' + ui.join('  ') + '\n'
    + 'npm run scenario -- <名称> [--hold]\n  ' + scenarioIds.join('  ') + '  save-conflict\n'
}

function isolatedCwd(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ply2-verify-list-'))
  t.after(() => rmSync(cwd, {recursive: true, force: true}))
  mkdirSync(join(cwd, 'tests'))
  return cwd
}

function moduleUrl(source) {
  return 'data:text/javascript,' + encodeURIComponent(source)
}

// Extend the real registry for one CLI process without editing project files.
function withExtraScenarios(id) {
  const registry = new URL('./scenarios/index.mjs', import.meta.url).href
  const additions = `\nscenarios[${JSON.stringify(id)}] = scenarios['editor-save-conflict'];\n`
    + `scenarios[${JSON.stringify(scenarioAlias)}] = scenarios['editor-save-conflict'];\n`
  const loader = moduleUrl(`
    export async function load(url, context, nextLoad) {
      const result = await nextLoad(url, context)
      if (url !== ${JSON.stringify(registry)}) return result
      return {...result, source: Buffer.from(result.source).toString('utf8') + ${JSON.stringify(additions)}}
    }
  `)
  const preload = moduleUrl(`
    import {register} from 'node:module'
    register(${JSON.stringify(loader)})
  `)
  return ['--import', preload]
}

test('npm verify emits one JSON object containing all current list entries', () => {
  const cli = process.env.npm_execpath || (process.platform === 'win32' &&
    join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'))
  const result = spawnSync(cli ? process.execPath : 'npm', [...(cli ? [cli] : []),
    '--silent', 'run', 'verify', '--', '--list', '--json'], {
    cwd: root, encoding: 'utf8', timeout: 20_000, windowsHide: true
  })
  assertList(successfulOutput(result), {
    targets, ui: browserSuites(root), scenarios: [...scenarioIds, scenarioAlias]
  })
})

test('JSON listing tracks changes to both registries and emits the alias once', t => {
  const cwd = isolatedCwd(t)
  const ui = ['list-regression-ui']
  for (const file of ['list-regression-ui.mjs', 'excluded.test.mjs', 'desktop-fixture.mjs']) {
    writeFileSync(join(cwd, 'tests', file), '')
  }
  const addedScenario = 'list-regression-scenario'
  const stdout = successfulOutput(runVerify(['deliver', '--list', '--json'], {
    cwd, nodeArgs: withExtraScenarios(addedScenario)
  }))
  assertList(stdout, {targets, ui, scenarios: [...scenarioIds, addedScenario, scenarioAlias]})
  assert.deepEqual(readdirSync(cwd), ['tests'])
})

test('Chinese listing keeps its exact format and exits before delivery or scenario execution', t => {
  const cwd = isolatedCwd(t)
  writeFileSync(join(cwd, 'tests', 'listed-ui.mjs'), '')
  const expected = chineseList(['listed-ui'])
  assert.equal(successfulOutput(runVerify(['deliver', '--list'], {cwd})), expected)
  assert.equal(successfulOutput(runVerify(['scenario'], {cwd})), expected)
  assert.deepEqual(readdirSync(cwd), ['tests'])
})

test('existing argument validation still applies without JSON or list options', t => {
  const cwd = isolatedCwd(t)
  const cases = [
    [['editor', 'requirements'], /请指定一个验证目标/],
    [['ui/no-such-suite'], /未知验证目标 ui\/no-such-suite/],
    [['scenario', 'no-such-scenario'], /未知验证目标 scenario\/no-such-scenario/],
    [['scenario', 'save-conflict', '--hold', '--inject-conflict', '--base', 'HEAD'], /--base 用于 changed/],
    [['deliver', '--hold'], /--hold 用于单个场景/]
  ]
  for (const [args, message] of cases) {
    const result = runVerify(args, {cwd})
    assert.ifError(result.error)
    assert.equal(result.status, 1, args.join(' '))
    assert.match(result.stderr, message)
  }
  assert.deepEqual(readdirSync(cwd), ['tests'])
})
