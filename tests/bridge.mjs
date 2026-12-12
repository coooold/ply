// IPC contract test for the webview. The in-memory transport does not exercise native commands.
import {launchBrowser} from './diagnostics/evidence.mjs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'

const browser=await launchBrowser()
try{
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(3500)
  await page.addInitScript(()=>{
    const rows={}
    window.calls=[]
    window.__TAURI__={core:{invoke:async(method,args)=>{
      window.calls.push({method,args})
      if(method==='load')return rows[args.name]||null
      if(method==='agent_availability')return {Codex:true,Claude:false}
      if(method==='save'){
        const revision=rows[args.name]?.revision||0
        if(args.expected!==revision)throw Error('stale write')
        rows[args.name]={revision:revision+1,data:args.data}
        return revision+1
      }
      if(method==='import_file')return {path:'src/test.ts',text:'const changed = 1',base:'const initial = 2',project:'repo-a',head:'1234567890',branch:'main'}
      if(method==='export_file')return true
      if(method==='ask'&&args.prompt.includes('产品方案和技术方案'))return JSON.stringify({title:'本机验证',goal:'验证本机操作',criteria:['副本可另存'],implementation:'读写副本',verification:['验证另存结果']})
      if(method==='ask')return new Promise(resolve=>{window.finishAsk=resolve})
      throw Error(method)
    }}}
  })
  await page.goto(pathToFileURL(resolve(process.env.PLY2_DIST??'dist','index.html')).href)
  const say=async s=>{const el=page.getByLabel('输入消息');await el.fill(s);await el.press('Enter')}
  await page.getByRole('button',{name:'新建需求'}).click()
  await page.getByLabel('需求内容或链接').fill('本机验证')
  await page.getByText('创建需求',{exact:true}).click()
  await page.getByRole('button',{name:'新建任务',exact:true}).click()
  await page.getByLabel('任务名称').fill('验证导入')
  // This contract case needs a runnable task. Dependency gating is exercised in task-runs-ui.
  await page.getByRole('button',{name:'创建任务',exact:true}).click()
  await page.locator('.chatHead').getByText('T3 验证导入').waitFor()
  const settings=page.getByRole('button',{name:'发送设置',exact:true})
  const agent=page.getByLabel('会话 Agent'),model=page.getByLabel('模型'),effort=page.getByLabel('推理强度')
  const fast=page.getByRole('switch',{name:'Fast',exact:true})
  await settings.click()
  assert.deepEqual([await agent.inputValue(),await model.inputValue(),await effort.inputValue(),await fast.isChecked()],
    ['Codex','gpt-6.3-astra','medium',false])
  await say('解释当前实现')
  await page.waitForFunction(()=>typeof window.finishAsk==='function')
  assert.equal(await settings.getAttribute('aria-expanded'),'false')
  await page.locator('button.agent-toggle:disabled').waitFor()
  assert.ok(await settings.isDisabled())
  await page.evaluate(()=>{window.finishAsk('默认配置回复');delete window.finishAsk})
  await page.getByText('默认配置回复',{exact:true}).waitFor()
  await settings.click()
  await agent.selectOption('Claude')
  await page.getByText('未找到 Claude CLI').waitFor()
  assert.ok(await fast.isDisabled())
  await model.selectOption('opus')
  await effort.selectOption('high')
  await fast.click()
  assert.match(await settings.getAttribute('title'),/Claude Opus · high · Fast 已开启/)
  await model.selectOption('sonnet')
  assert.ok(await fast.isDisabled())
  assert.equal(await fast.isChecked(),false)
  await model.selectOption('opus')
  assert.equal(await fast.isChecked(),false)
  await fast.click()
  await settings.click()
  await say('@Claude 解释代码')
  await page.waitForFunction(()=>typeof window.finishAsk==='function')
  const running=page.getByRole('button',{name:'正在运行的 Agent',exact:true})
  await running.filter({hasText:/运行 1 \//}).waitFor()
  assert.match(await running.innerText(),/运行 1 \//)
  await running.click()
  const request=page.locator('.queue').getByRole('button',{name:/T3 验证导入.*Claude.*运行中/})
  await request.click()
  await page.evaluate(()=>window.finishAsk('审查通过'))
  await page.getByText('审查通过',{exact:true}).waitFor()
  await page.waitForFunction(()=>document.querySelector('button[aria-label="正在运行的 Agent"]')?.textContent.includes('运行 0 /'))
  await page.waitForFunction(()=>window.calls.filter(c=>c.method==='save').some(c=>c.args.data.includes('审查通过')))
  const calls=await page.evaluate(()=>window.calls)
  const requests=calls.filter(c=>c.method==='ask').slice(1).map(c=>c.args)
  for(const {prompt,sessionId} of requests){
    assert.equal(sessionId,'')
    assert.equal(JSON.parse(prompt.split('\n')[0]).任务,'T3 验证导入')
  }
  assert.deepEqual(requests.map(({prompt,sessionId,...args})=>({...args,prompt:prompt.slice(prompt.indexOf('\n')+1)})),[
    {agent:'Codex',prompt:'解释当前实现',model:'gpt-6.3-astra',effort:'medium',fast:false,pstack:'develop'},
    {agent:'Claude',prompt:'以下 JSON 是当前会话之前的问答。请结合问答回答本次消息。\n[{"question":"解释当前实现","agent":"Codex","answer":"默认配置回复"}\n]\n\n本次消息\n解释代码',model:'opus',effort:'high',fast:true,pstack:'develop'}
  ])
  assert.deepEqual(JSON.parse(calls.filter(c=>c.method==='save').at(-1).args.data).requests[0].tasks[2].talk.composer,
    {agent:'Claude',model:'opus',effort:'high',fast:true})
  assert.equal(JSON.parse(calls.filter(c=>c.method==='save').at(-1).args.data).requests[0].tasks[2].phase,'开发')
  assert.equal(await page.locator('.toast').getByText('stale write').count(),0)
  console.log('PASS 桌面 IPC 契约（内存替身）：有序保存、会话上下文、CLI 回复不推进任务')
}finally{await browser.close()}
