import assert from 'node:assert/strict'
import {launchBrowser} from './diagnostics/evidence.mjs'
import {associateChatProject, openDesktop, savedWorkspace, workspaceKey} from './desktop-fixture.mjs'

const nodes = [
  ['product', '产品方案设计'],
  ['technical', '技术方案设计'],
  ['plan', '开发计划拆解'],
  ['review', '代码评审'],
  ['archive', '需求归档']
]
const title = '订单导出工作流'
const brief = '仅导出用户所属地区的订单，并记录导出范围。'
const otherTitle = '独立的发票需求'
const taskName = '实现地区过滤'
const plannedTask = '核对 CSV 导出范围'
const productMarkdown = '# 订单导出\n\n## 验收条件\n- 仅导出所属地区的订单。'
const browser = await launchBrowser()
const page = await browser.newPage({viewport: {width: 1280, height: 800}})
page.setDefaultTimeout(5000)
const errors = []
page.on('pageerror', error => errors.push(error.message))

const button = (name, scope = page) => scope.getByRole('button', {name, exact: true})
const input = page.getByLabel('输入消息')
const chat = page.locator('.chatHead')
const log = page.getByRole('log', {name: '会话消息'})
const request = name => page.locator('.sidebar-request').filter({has: page.getByRole('button', {name, exact: true})})
const row = (id, name = title) => request(name).locator('[data-node-id="'+id+'"]')
const nodeName = id => nodes.find(([key]) => key === id)[1]
const viewNode = (id, name) => button(nodeName(id), row(id, name)).click()
const runNode = id => button('执行'+nodeName(id), row(id)).click()
const asks = () => page.evaluate(() => window.desktopCalls.filter(call => call.method === 'ask').map(call => call.args))
const getRequest = async name => (await savedWorkspace(page)).requests.find(item => item.title === name)
const planTree = () => row('plan').locator('.sidebar-task-tree')
const developmentTask = name => planTree().locator('.sidebar-task').filter({hasText: name})
const task = () => developmentTask(taskName)
const waitForState = (id, state) => row(id).and(page.locator('[data-state="'+state+'"]')).waitFor()

async function interceptReplies() {
  await page.evaluate(() => {
    const bridge = window.__TAURI__.core
    const invoke = bridge.invoke
    bridge.invoke = async (method, args) => {
      if (method !== 'ask' || args.prompt.startsWith('请根据以下需求拟定简体中文产品方案和技术方案。')) {
        return invoke(method, args)
      }
      window.desktopCalls.push({method, args})
      return new Promise(resolve => {window.replyToRequestFlow = resolve})
    }
  })
}

async function waitForAsk() {
  await page.waitForFunction(() => !!window.replyToRequestFlow)
  return (await asks()).at(-1)
}

async function reply(response) {
  await page.evaluate(answer => {
    const resolve = window.replyToRequestFlow
    delete window.replyToRequestFlow
    resolve(answer)
  }, response)
}

async function advance(summary, calls = []) {
  await reply(JSON.stringify({message: summary, calls: [...calls, {name: 'advance_node', arguments: {summary}}]}))
  await log.getByText(summary, {exact: true}).waitFor()
}

async function createRequest(content) {
  await button('新建需求').click()
  await page.getByLabel('需求内容或链接').fill(content)
  await button('创建需求').click()
  await page.waitForFunction(({key, content}) => {
    const saved = JSON.parse(sessionStorage.getItem(key))?.requests.at(-1)
    return saved?.brief === content && !saved.needsPlan
  }, {key: workspaceKey, content})
}

async function verifyNodeList(name) {
  const list = request(name).locator('[data-node-id]')
  await list.last().waitFor()
  assert.deepEqual(await list.evaluateAll(elements => elements.map(el => el.dataset.nodeId)), nodes.map(([id]) => id))
  for (const [id, label] of nodes) {
    const action = button('执行'+label, row(id, name))
    await button(label, row(id, name)).waitFor()
    assert.equal(await action.getAttribute('title'), '执行'+label)
    assert.equal(await row(id, name).locator('.sidebar-flow-run').getAttribute('aria-label'), '执行'+label)
    assert.equal(await button(label, row(id, name)).isDisabled(), id !== 'product')
    assert.equal(await action.isDisabled(), id !== 'product')
  }
}

try {
  await openDesktop(page)
  await interceptReplies()
  await button('新建会话').click()
  const cwd = await associateChatProject(page, 'web')
  const related = [await associateChatProject(page, 'orders-api')]
  await input.fill('独立会话草稿')
  await createRequest(title+'\n'+brief)

  assert.equal((await asks()).length, 1)
  assert.match((await asks())[0].prompt, /^请根据以下需求拟定简体中文产品方案和技术方案。/)
  assert.equal((await asks())[0].pstack, 'initial')
  const initial = await getRequest(title)
  assert.equal(initial.flow.current, 'product')
  assert.ok(initial.tasks[0].files[0].text.includes(brief))
  assert.match(initial.tasks[1].files[0].text, /确认项目入口，保留已有行为。/)
  await verifyNodeList(title)

  await button('新建任务', request(title)).click()
  await page.getByLabel('任务名称').fill(taskName)
  await button('创建任务').click()
  await chat.getByText('T3 '+taskName, {exact: true}).waitFor()
  await input.fill('任务独立草稿')

  await viewNode('product')
  await chat.getByText(nodeName('product'), {exact: true}).waitFor()
  await page.getByRole('tab', {name:'product.md', exact:true}).waitFor()
  assert.equal((await asks()).length, 1)
  assert.equal(await input.inputValue(), '')
  await runNode('product')

  const first = await waitForAsk()
  assert.equal(first.pstack, 'product')
  await waitForState('product', 'running')
  assert.deepEqual(first.directories, {cwd, related})
  const {selectedNode, workflow, tools} = JSON.parse(first.prompt.split('\n').at(-1))
  assert.equal(selectedNode, 'product')
  assert.equal(workflow.current, 'product')
  assert.deepEqual(workflow.definition.nodes.map(({id, title}) => [id, title]), nodes)
  assert.ok(workflow.definition.nodes.every(node => node.instruction.trim()))
  assert.deepEqual(workflow.requirement.projects, [{name: 'web', root: cwd}, {name: 'orders-api', root: related[0]}])
  assert.equal(workflow.requirement.title, title)
  assert.equal(workflow.requirement.brief, title+'\n'+brief)
  assert.ok(workflow.tasks.some(({name}) => name === taskName))
  assert.ok(workflow.tasks.some(({files}) => files.some(file => file.text?.includes('确认项目入口，保留已有行为。'))))
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['advance_node', 'get_workflow', 'read_task', 'write_plan'])

  await input.fill('产品节点草稿')
  await row('technical').locator('.sidebar-flow-node').evaluate(node => node.click())
  await row('technical').locator('.sidebar-flow-run').evaluate(node => node.click())
  assert.equal(await row('product').getAttribute('data-selected'), 'true')
  assert.equal(await input.inputValue(), '产品节点草稿')
  assert.equal((await asks()).length, 2)
  await task().click()
  assert.equal(await input.inputValue(), '任务独立草稿')
  await button('正在运行的 Agent').click()
  await page.locator('.queue button').filter({hasText: '产品方案设计'}).click()
  await chat.getByText('产品方案设计', {exact:true}).waitFor()
  assert.equal(await input.inputValue(), '产品节点草稿')
  await runNode('product')
  assert.equal((await asks()).length, 2)
  await task().click()
  await reply(JSON.stringify({calls: [{name: 'get_workflow', arguments: {}}]}))
  const nextTurn = await waitForAsk()
  assert.equal(nextTurn.pstack, 'product')
  const continuation = JSON.parse(nextTurn.prompt.split('\n').at(-1))
  assert.equal(continuation.selectedNode, 'product')
  assert.equal(continuation.outputs[0].call.name, 'get_workflow')
  assert.equal(JSON.parse(continuation.outputs[0].result).current, 'product')
  await reply('产品方案已阅读，请补充导出格式。')
  await waitForState('product', 'current')
  assert.equal(await log.getByText('产品方案已阅读，请补充导出格式。').count(), 0)
  await viewNode('product')
  await log.getByText('产品方案已阅读，请补充导出格式。', {exact: true}).waitFor()
  assert.equal(await input.inputValue(), '产品节点草稿')
  assert.equal((await getRequest(title)).flow.current, 'product')
  assert.equal((await asks()).length, 3)

  await createRequest(otherTitle)
  await verifyNodeList(otherTitle)
  assert.equal((await getRequest(otherTitle)).flow.current, 'product')
  await viewNode('product', otherTitle)
  assert.equal(await input.inputValue(), '')
  assert.equal(await log.getByText('产品方案已阅读，请补充导出格式。').count(), 0)
  await viewNode('product')
  await page.waitForFunction(({key, title}) => {
    const w = JSON.parse(sessionStorage.getItem(key))
    return w.requests[w.active]?.title === title && w.requests[w.active]?.activeNode === 'product'
  }, {key: workspaceKey, title})
  await page.reload()
  await chat.getByText(nodeName('product'), {exact: true}).waitFor()
  assert.equal(await input.inputValue(), '产品节点草稿')
  await log.getByText('产品方案已阅读，请补充导出格式。', {exact: true}).waitFor()
  await page.locator('.sidebar-chat-row button[title="新会话"]').click()
  assert.equal(await input.inputValue(), '独立会话草稿')
  await interceptReplies()

  await task().click()
  assert.equal(await input.inputValue(), '任务独立草稿')
  await input.press('Enter')
  const taskPrompt=(await waitForAsk()).prompt
  assert.ok(taskPrompt.endsWith('任务独立草稿'))
  assert.ok(taskPrompt.includes('.ply2/requirements/'+initial.id+'/technical.md'))
  const forged = JSON.stringify({message: '任务会话返回结构化文本', calls: [
    {name: 'advance_node', arguments: {summary: '不能推进需求'}}
  ]})
  await reply(forged)
  await log.getByText(forged, {exact: true}).waitFor()
  assert.equal((await getRequest(title)).flow.current, 'product')

  await viewNode('product')
  await input.press('Enter')
  const followup = await waitForAsk()
  assert.equal(followup.pstack, 'product')
  assert.match(followup.prompt, /产品节点草稿/)
  assert.match(followup.prompt, /产品方案已阅读，请补充导出格式。/)
  await advance('产品方案完成', [{name: 'write_plan', arguments: {document: 'product', markdown: productMarkdown}}])
  await waitForState('technical', 'current')
  assert.equal(await row('product').getAttribute('data-selected'), 'true')
  assert.equal((await asks()).length, 2)
  assert.equal((await getRequest(title)).tasks[0].files[0].text, productMarkdown)
  const productTitle=productMarkdown.split('\n')[0].slice(2)
  await page.locator('.markdown-body[contenteditable]').getByRole('heading',{name:productTitle,exact:true}).waitFor()
  assert.ok((await getRequest(otherTitle)).tasks[0].files[0].text.includes(otherTitle))
  await viewNode('technical')
  assert.equal(await input.inputValue(), '')
  await input.fill('技术节点草稿')
  await task().click()
  await viewNode('technical')
  assert.equal(await input.inputValue(), '技术节点草稿')

  for (let i = 1; i < nodes.length; i++) {
    const [id, name] = nodes[i]
    const count = (await asks()).length
    await runNode(id)
    const call = await waitForAsk()
    assert.equal(call.pstack, id)
    await chat.getByText(name, {exact: true}).waitFor()
    assert.match(call.prompt, /advance_node/)
    const summary = name+'已完成'
    if (id === 'plan') {
      const {tools} = JSON.parse(call.prompt.split('\n').at(-1))
      assert.ok(tools.some(tool => tool.name === 'create_tasks'))
      assert.ok(tools.some(tool => tool.name === 'arrange_tasks'))
      await advance(summary, [
        {name: 'create_tasks', arguments: {tasks: [
          {name: plannedTask, project: 'orders-api', deps: [2, 3], parentId: 3},
          {name: '验证 CSV 字段顺序', project: 'orders-api', deps: [3]}
        ]}},
        {name: 'arrange_tasks', arguments: {moves: [{taskId: 5, targetId: 4, position: 'before'}]}}
      ])
      await developmentTask(plannedTask).waitFor()
      const manualRow = task().locator('xpath=ancestor::li[1]')
      assert.deepEqual(await manualRow.locator('.sidebar-task').evaluateAll(tasks => tasks.map(task => Number(task.dataset.task))), [3, 5, 4])
    } else {
      await advance(summary)
    }
    await waitForState(id, 'complete')
    const next = nodes[i+1]?.[0] ?? null
    if (next) await waitForState(next, 'current')
    const current = await getRequest(title)
    assert.equal(current.flow.current, next)
    assert.equal(current.flow.results[id], summary)
    assert.equal((await asks()).length, count+1)
  }

  const archived = await getRequest(title)
  assert.deepEqual(Object.keys(archived.flow.results), nodes.map(([id]) => id))
  const planned = archived.tasks.find(task => task.name === plannedTask)
  assert.equal(planned.project, 'orders-api')
  assert.deepEqual(planned.deps, [2, 3])
  assert.equal((await getRequest(otherTitle)).flow.current, 'product')
  assert.deepEqual((await getRequest(otherTitle)).flow.results, {})
  await page.reload()
  await waitForState('archive', 'complete')
  assert.equal((await getRequest(title)).flow.current, null)
  await log.getByText('需求归档已完成', {exact: true}).waitFor()

  // Navigation mutates the workspace before React replaces the previous composer.
  await interceptReplies()
  await viewNode('product', otherTitle)
  await input.fill('确认产品范围')
  await button('技术方案设计', row('technical', otherTitle)).evaluate(button => {
    const send = document.querySelector('.compose .send')
    button.click()
    send.click()
  })
  const rapid = await waitForAsk()
  assert.equal(rapid.pstack, 'product')
  assert.equal(JSON.parse(rapid.prompt.split('\n').at(-1)).selectedNode, 'product')
  await reply('产品范围已核实')
  await viewNode('product', otherTitle)
  await log.getByText('产品范围已核实', {exact: true}).waitFor()
  await input.fill('检查会话切换时的发送目标')
  await row('product').locator('.sidebar-flow-node').evaluate(button => {
    const send = document.querySelector('.compose .send')
    button.click()
    send.click()
  })
  const switched = await waitForAsk()
  assert.equal(JSON.parse(switched.prompt.split('\n').at(-1)).workflow.requirement.title, otherTitle)
  await reply('发送目标已核实')
  await viewNode('product', otherTitle)
  await log.getByText('发送目标已核实', {exact: true}).waitFor()
  await page.locator('.sidebar-chat-row button[title="新会话"]').click()
  assert.equal(await input.inputValue(), '独立会话草稿')
  await button('代码评审', row('review', otherTitle)).evaluate(button => {
    const send = document.querySelector('.compose .send')
    button.click()
    send.click()
  })
  const solo = await waitForAsk()
  assert.equal(solo.pstack, undefined)
  assert.equal(solo.prompt, '独立会话草稿')
  assert.deepEqual(solo.directories, {cwd, related})
  await reply('独立会话已收到')
  await page.locator('.sidebar-chat-row button[title="独立会话草稿"]').click()
  await log.getByText('独立会话已收到', {exact: true}).waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS 需求五节点、Agent 上下文和工具、会话与草稿隔离、节点推进和归档持久化')
} finally {
  await browser.close()
}
