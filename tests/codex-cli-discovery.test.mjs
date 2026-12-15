import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'

const macOS = { skip: process.platform !== 'darwin' && '后备安装位置仅适用于 macOS' }
const agentModule = new URL('../scripts/autopilot/agent.mjs', import.meta.url).href
const prompt = '请核对交付记录中的验收标记。'
const schema = {
  type: 'object',
  properties: { installation: { type: 'string' }, prompt: { type: 'string' }, path: { type: 'string' } },
  required: ['installation', 'prompt', 'path'],
  additionalProperties: false,
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ply codex discovery '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'isolated home')
  const tools = join(root, 'tools')
  const fallback = join(home, '.local', 'bin', 'codex')
  mkdirSync(join(home, '.local', 'bin'), { recursive: true })
  mkdirSync(tools)
  symlinkSync(process.execPath, join(tools, 'node'))

  // This is an external protocol fixture, not a replacement for the launcher:
  // ask still finds and starts a real process, sends stdin and reads its reply.
  function install(file, installation, mode = 0o755) {
    writeFileSync(file, `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
if (process.argv[2] !== 'exec' || !process.argv.includes('--output-last-message')) process.exit(2);
const output = process.argv[process.argv.indexOf('--output-last-message') + 1];
const config = process.argv.find(value => value.startsWith('agents.ply_cr_reviewer.config_file='));
const review = config ? {
  model: process.argv[process.argv.indexOf('-m') + 1],
  effort: process.argv.find(value => value.startsWith('model_reasoning_effort=')),
  feature: process.argv[process.argv.indexOf('--enable') + 1],
  reviewer: readFileSync(JSON.parse(config.slice(config.indexOf('=') + 1)), 'utf8')
} : undefined;
writeFileSync(output, JSON.stringify({
  installation: ${JSON.stringify(installation)},
  prompt: readFileSync(0, 'utf8'),
  path: process.env.PATH,
  review
}));
`, { mode })
  }

  function ask(label, directories = [], role = '验收') {
    const path = [...directories, tools].join(delimiter)
    const dir = join(root, label)
    const source = `
      import { ask } from ${JSON.stringify(agentModule)};
      const reply = await ask({ cwd: process.cwd(), dir: ${JSON.stringify(dir)},
        role: ${JSON.stringify(role)}, prompt: ${JSON.stringify(prompt)}, schema: ${JSON.stringify(schema)}, timeoutMs: 5000 });
      process.stdout.write(JSON.stringify(reply));
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
      cwd: root, env: { HOME: home, PATH: path }, encoding: 'utf8', timeout: 10000,
    })
    assert.ifError(result.error)
    return { ...result, path, dir }
  }

  return { root, fallback, install, ask }
}

function expectReply(result, installation) {
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { installation, prompt, path: result.path })
}

test('自动交付在精简 PATH 下可通过 HOME 安装符号链接启动 Codex 并取得回复', macOS, t => {
  const { root, fallback, install, ask } = fixture(t)
  const executable = join(root, 'codex-installed')
  install(executable, 'HOME 安装')
  symlinkSync(executable, fallback)

  expectReply(ask('fallback'), 'HOME 安装')
  const result = ask('review', [], 'review')
  assert.equal(result.status, 0, result.stderr)
  const { review } = JSON.parse(result.stdout)
  assert.equal(review.model, 'gpt-6.3-astra')
  assert.equal(review.effort, 'model_reasoning_effort="high"')
  assert.equal(review.feature, 'multi_agent_v2')
  assert.match(review.reviewer, /model = "gpt-6\.3-astra"/)
  assert.match(review.reviewer, /model_reasoning_effort = "high"/)
})

test('后备安装与多个 PATH 版本并存时，自动交付使用 PATH 中首个可执行版本', macOS, t => {
  const { root, fallback, install, ask } = fixture(t)
  install(fallback, 'HOME 安装')
  const directories = ['不可执行', '最先可用', '后续可用'].map((label, index) => {
    const directory = join(root, label)
    mkdirSync(directory)
    install(join(directory, 'codex'), label, index ? 0o755 : 0o644)
    return directory
  })

  expectReply(ask('path-first', directories), '最先可用')
})

test('没有可运行的 Codex 时自动交付提示检查安装和 PATH', macOS, async t => {
  const cases = {
    '未安装': () => {},
    '无执行权限': ({ fallback, install }) => install(fallback, '不可运行', 0o644),
    '失效符号链接': ({ root, fallback }) => symlinkSync(join(root, 'missing'), fallback),
    '同名目录': ({ fallback }) => mkdirSync(fallback),
  }
  for (const [label, prepare] of Object.entries(cases)) {
    await t.test(label, t => {
      const work = fixture(t)
      prepare(work)
      const result = work.ask('not-found')
      assert.ok(result.status > 0, '未找到 CLI 应报错退出')
      assert.match(result.stderr, /验收.*Codex.*安装.*PATH/)
      assert.ok(result.stderr.includes(result.dir), '错误应给出本次调用的记录目录')
    })
  }
})
