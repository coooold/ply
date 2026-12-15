import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {mkdtemp, rm} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {tmpdir} from 'node:os'
import {isAbsolute, join} from 'node:path'
import test from 'node:test'
import {pathToFileURL} from 'node:url'
import {transformSync} from 'esbuild'
import {createElement as h} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {buildFrontend} from '../scripts/build.mjs'
import {seed} from '../src/data/seed.ts'
import {selectNode} from '../src/domain/requestFlow.ts'
import {label, newTask, openTask, request, thread} from '../src/domain/workflow.ts'

function workspace() {
  const w = seed()
  w.settings.locale = 'zh-CN'
  w.chats = [{...thread(), title:'独立对话', draft:'独立草稿'}]
  const r = request('回归夹具', '', w.settings)
  const t = newTask(r, '验证输入框', '', [], [])
  w.requests = [r]
  openTask(w, 0, t)
  return {w, r, t}
}

async function chatComponents() {
  const src = new URL('../src/', import.meta.url).href
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(src) && specifier.startsWith('.')) {
        for (const suffix of ['.ts', '.tsx']) {
          const file = new URL(specifier + suffix, context.parentURL)
          if (existsSync(file)) return next(file.href, context)
        }
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (url.startsWith(src) && url.endsWith('.css')) return {format:'module', source:'', shortCircuit:true}
      if (url.startsWith(src) && /\.tsx?$/.test(url)) {
        const {code} = transformSync(readFileSync(new URL(url), 'utf8'), {
          loader: url.endsWith('.tsx') ? 'tsx' : 'ts', jsx:'automatic'
        })
        return {format:'module', source:code, shortCircuit:true}
      }
      return next(url, context)
    }
  })
  try {
    const [{Chat}, {Context}, {I18nProvider}] = await Promise.all([
      import('../src/ui/Chat.tsx'), import('../src/ui/context.ts'), import('../src/i18n/index.ts')
    ])
    return {Chat, Context, I18nProvider}
  } finally {
    hook.deregister()
  }
}

// React emits quoted attributes. Track effective initial visibility through
// ancestors: children of a closed native popover are not exposed, even if
// they are present in the rendered HTML.
function initiallyExposed(markup) {
  const stack = []
  const exposed = []
  const voidTags = new Set(['br','hr','img','input','link','meta','source','wbr','area','base','col','embed','param','track'])
  for (const [, close, tag, text] of markup.matchAll(/<(\/?)([a-z][\w-]*)([^>]*)>/gi)) {
    if (close) {
      assert.equal(stack.pop()?.tag, tag, '渲染输出中的元素应正确嵌套')
      continue
    }
    const attrs = new Map([...text.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)]
      .map(([,name,value])=>[name.toLowerCase(), value ?? '']))
    const hidden = stack.at(-1)?.hidden || attrs.has('hidden') || attrs.has('inert') ||
      attrs.get('aria-hidden') === 'true' || attrs.has('popover') || tag === 'dialog' && !attrs.has('open')
    if (!hidden) exposed.push({tag, attrs})
    if (!voidTags.has(tag)) stack.push({tag, hidden})
  }
  return exposed
}

test('独立会话、规划节点和任务首次渲染时只暴露一个配置入口', async t => {
  const {Chat, Context, I18nProvider} = await chatComponents()
  for (const entry of ['独立会话', '规划节点', '开发任务']) {
    await t.test(entry, () => {
      const {w, r, t: task} = workspace()
      let channel = task.talk
      if (entry === '独立会话') channel = w.chats[w.chat = 0]
      if (entry === '规划节点') channel = selectNode(w, r, 'product')
      channel.draft = '未发送的草稿'
      channel.composer = {agent:'Claude', model:'sonnet', effort:'high', fast:false}
      const controller = {w, r, t:task, running:[], projects:[]}
      const markup = renderToStaticMarkup(h(I18nProvider, {locale:'zh-CN'},
        h(Context.Provider, {value:controller}, h(Chat))))
      const controls = initiallyExposed(markup)
      const named = (tag, name) => controls.filter(control => control.tag === tag && control.attrs.get('aria-label') === name)
      const alwaysExposedSettings = controls.filter(({tag,attrs}) =>
        ['select','input','button'].includes(tag) && ['Agent','模型','推理强度','Fast'].includes(attrs.get('aria-label')))
      assert.deepEqual(alwaysExposedSettings.map(({attrs})=>attrs.get('aria-label')), [],
        '未展开时四项设置不应常驻在对话中')
      assert.equal(named('button','会话配置').length, 1)
      assert.equal(named('textarea','输入消息').length, 1)
      assert.equal(named('button','发送消息').length, 1)
      assert.equal(named('button','发送消息')[0].attrs.has('disabled'), false)
    })
  }
})

// 可选的真实浏览器布局回归。不把浏览器或 Playwright 下载加入默认 Node 套件。
// 例：PLY_COMPOSER_PLAYWRIGHT=/绝对路径/playwright/index.mjs node --test tests/chat-composer-compact-layout.test.mjs
const browserDriver = process.env.PLY_COMPOSER_PLAYWRIGHT
if (browserDriver) test('真实排版：换行、溢出、收缩、分栏和重载', {timeout:30000}, async t => {
  const {chromium} = await import(isAbsolute(browserDriver) ? pathToFileURL(browserDriver).href : browserDriver)
  const outdir = await mkdtemp(join(tmpdir(), 'ply-composer-'))
  t.after(()=>rm(outdir,{recursive:true,force:true}))
  const browser = await chromium.launch({ignoreDefaultArgs:['--hide-scrollbars']})
  t.after(()=>browser.close())
  await buildFrontend({outdir})
  const page = await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(2500)
  await page.route('https://ply.test/**', async route => {
    const path = new URL(route.request().url()).pathname
    const asset = {'/':'index.html','/app.js':'app.js','/app.css':'app.css','/searchWorker.js':'searchWorker.js','/mermaid.min.js':'mermaid.min.js'}[path]
    if (asset) await route.fulfill({path:join(outdir, asset)})
    else await route.fulfill({status:404})
  })
  const {w, t:task} = workspace()
  w.settings.send = 'mod'
  await page.addInitScript(initial => {
    window.__TAURI__ = {core:{async invoke(command, args) {
      if (command === 'load') return JSON.parse(localStorage.getItem('workspace')) ?? {revision:1,data:JSON.stringify(initial)}
      if (command === 'save') {
        const revision = args.expected + 1
        localStorage.setItem('workspace',JSON.stringify({revision,data:args.data}))
        return revision
      }
      if (command === 'agent_availability') return {Codex:true,Claude:true}
      if (command === 'storage_info') return ['', '', null]
      if (command === 'ask') return '测试回复'
      throw Error('意外 IPC：' + command)
    }}}
  }, w)
  await page.goto('https://ply.test/')
  const chat = page.getByRole('region', {name:label(task),exact:true})
  const draft = chat.getByRole('textbox', {name:'输入消息'})
  const measure = () => draft.evaluate(el=>({
    height:el.getBoundingClientRect().height, width:el.clientWidth,
    overflow:el.scrollHeight-el.clientHeight, top:el.scrollTop,
  }))
  const fit = (size, context) => assert.ok(size.overflow <= 1 && size.height <= 145, context)
  await draft.fill('第一行')
  await draft.fill('')
  const empty = await measure()
  await draft.fill('第一行')
  const one = await measure()
  await draft.press('Enter')
  await draft.press('End')
  await page.keyboard.insertText('第二行')
  assert.equal(await draft.inputValue(), '第一行\n第二行')
  const two = await measure()
  assert.ok(two.height > one.height,'手动换行应增高')
  fit(two,'两行应完整显示')

  const wrapped = 'W'.repeat(112)
  await draft.fill(wrapped)
  const narrow = await measure()
  assert.ok(narrow.height > one.height,'无换行符的文字应折行并增高')
  fit(narrow,'未达上限时折行内容应完整显示')

  const splitter = page.getByRole('separator',{name:'调整对话栏宽度'})
  const rect = await splitter.boundingBox()
  assert.ok(rect)
  await page.mouse.move(rect.x + rect.width/2, rect.y + rect.height/2)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width/2 + 230, rect.y + rect.height/2, {steps:4})
  await page.mouse.up()
  await page.waitForFunction(({width,height}) => {
    const box = document.querySelector('textarea[aria-label="输入消息"]')
    return box.clientWidth > width && box.getBoundingClientRect().height < height
  }, narrow)
  const wide = await measure()
  fit(wide,'分栏放宽后仍应完整显示')
  await page.setViewportSize({width:980,height:800})
  await page.waitForFunction(({width,height}) => {
    const box = document.querySelector('textarea[aria-label="输入消息"]')
    return box.clientWidth < width && box.getBoundingClientRect().height > height
  }, wide)
  assert.equal(await draft.inputValue(), wrapped)

  const overflowing = Array.from({length:16}, (_,i)=>'第'+(i+1)+'行').join('\n')
  await draft.fill(overflowing)
  const full = await measure()
  assert.ok(full.height > two.height && full.height <= 145 && full.overflow > 1,'超过 145px 才应滚动')
  await draft.evaluate(el=>{el.scrollTop=0})
  await draft.hover()
  await page.mouse.wheel(0, 200)
  await page.waitForFunction(()=>document.querySelector('textarea[aria-label="输入消息"]').scrollTop > 0)
  await page.waitForFunction(text=>JSON.parse(JSON.parse(localStorage.workspace).data)
    .requests[0].tasks.some(task=>task.talk.draft === text), overflowing)
  await page.reload()
  assert.equal(await draft.inputValue(), overflowing)
  const restored = await measure()
  assert.equal(restored.height, full.height,'重载后无需输入即恢复多行高度')
  assert.ok(restored.overflow > 1)

  await draft.fill('删减到一行')
  const shrunk = await measure()
  fit(shrunk,'删减后不应仍有纵向溢出')
  assert.equal(shrunk.height, one.height)
  assert.equal(shrunk.top, 0)
  await draft.fill('发送后\n恢复单行')
  await draft.press('Control+Enter')
  assert.equal(await draft.inputValue(), '')
  assert.equal((await measure()).height, empty.height)

  await draft.fill('配置后继续编辑的草稿')
  const config = chat.getByRole('button',{name:'会话配置',exact:true})
  const agent = chat.getByRole('combobox',{name:'Agent',exact:true})
  const model = chat.getByRole('combobox',{name:'模型',exact:true})
  const effort = chat.getByRole('combobox',{name:'推理强度',exact:true})
  const fast = chat.getByRole('checkbox',{name:'Fast',exact:true})
  assert.equal(await chat.getByRole('combobox').count(), 0)
  assert.equal(await fast.count(), 0)
  await config.press('Enter')
  const panel = chat.getByRole('dialog',{name:'会话配置'})
  assert.equal(await panel.getByRole('button').count(),0)
  assert.equal(await panel.getByRole('heading').count(),0)
  const bounds = await panel.boundingBox()
  assert.ok(bounds && bounds.height < 170 && bounds.width <= 300, '四项设置应紧凑排列，不能拉伸到整个窗口')
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= (await config.boundingBox()).y, '弹窗应完整显示在配置入口上方')
  assert.ok(await panel.evaluate(el=>el.scrollHeight <= el.clientHeight), '常规窗口高度下无需滚动设置')
  await agent.selectOption('Claude')
  assert.equal(await model.inputValue(), '', '切换到 Claude 应使用 CLI 默认模型')
  assert.equal(await effort.inputValue(), 'medium')
  assert.equal(await fast.isEnabled(), false)
  await model.selectOption('opus')
  await effort.selectOption('high')
  await fast.check()
  await page.keyboard.press('Escape')
  await model.waitFor({state:'hidden'})
  assert.equal(await chat.getByRole('combobox').count(), 0)
  assert.equal(await fast.count(), 0)
  assert.match(await config.innerText(), /Claude Opus/)
  assert.equal(await draft.inputValue(), '配置后继续编辑的草稿')
  await config.click()
  await model.selectOption('sonnet')
  assert.equal(await fast.isEnabled(), false)
  assert.equal(await fast.isChecked(), false)
  await config.click()
  await panel.waitFor({state:'hidden'})
  await config.click()
  await agent.waitFor({state:'visible'})
  await agent.focus()
  await draft.focus()
  await panel.waitFor({state:'hidden'})
  assert.equal(await draft.inputValue(), '配置后继续编辑的草稿')
})
