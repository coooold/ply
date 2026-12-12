import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright'

const json = (dir,name,value) => writeFile(join(dir,name+'.json'),JSON.stringify(value,null,2)+'\n')

// Installed on the test page before its fake Tauri bridge. Keep the original
// return value and report both fulfilled and rejected IPC, including across reloads.
function observeBridge() {
  let bridge
  function record(value) {
    const core = value?.core
    if (!core?.invoke) return value
    let current
    const originals = new WeakMap()
    function install(fn) {
      // Tests often install a new handler and delegate back to the old one.
      // Only trace the outermost call, even when a handler is later restored.
      fn=originals.get(fn)??fn
      current = function(method,args) {
        if (current!==wrapper) return fn.call(this,method,args)
        const id = crypto.randomUUID()
        const start = performance.now()
        const finish = (status,detail) => {
          window.recordIpc({id,method,status,detail,elapsedMs:Math.round(performance.now()-start)})
        }
        window.recordIpc({id,method,status:'pending',time:Date.now(),
          path:args?.path,root:args?.root,version:args?.expected?.head??args?.head})
        try {
          const result = fn.call(this,method,args)
          Promise.resolve(result).then(value=>finish('ok',typeof value==='object' && value!==null
            ? Object.keys(value).slice(0,12) : String(value).slice(0,140)),error=>finish('error',String(error)))
          return result
        } catch(error) { finish('error',String(error)); throw error }
      }
      const wrapper=current
      originals.set(current,fn)
    }
    install(core.invoke)
    Object.defineProperty(core,'invoke',{get:()=>current,set:install,configurable:true})
    return value
  }
  bridge=record(window.__TAURI__)
  Object.defineProperty(window,'__TAURI__',{get:()=>bridge,set:value=>{bridge=record(value)},configurable:true})
}

async function observe(page,dir) {
  await mkdir(dir,{recursive:true})
  const ipc = new Map(), errors=[], messages=[]
  await page.exposeFunction('recordIpc',event=>ipc.set(event.id,{...ipc.get(event.id),...event}))
  await page.addInitScript(observeBridge)
  page.on('pageerror',err=>errors.push(err.stack??String(err)))
  page.on('console',msg=>messages.push({type:msg.type(),text:msg.text().slice(0,2000)}))
  const trace=page.context().tracing
  await trace.start({screenshots:true,snapshots:true,sources:true})
  const snapshot = async name=>{
    if (page.isClosed() || page.url()==='about:blank') return
    await page.screenshot({path:join(dir,name+'.png'),timeout:5000})
    const state=await page.evaluate(()=>{
      const read=key=>JSON.parse(sessionStorage.getItem(key))
      const key='ply2.test.workspace'
      return {url:location.href,workspace:read(key)??read('workspace'),files:read(key+'.projectFiles'),
        revision:read(key+'.revision'),focus:document.activeElement?.getAttribute('aria-label'),
        notices:[...document.querySelectorAll('[role=status],[role=alert]')].map(el=>el.textContent)}
    })
    await json(dir,name==='screenshot'?'state':name,state)
  }
  return {errors,snapshot,async finish() {
    try {
      await snapshot('screenshot')
    } finally {
      await Promise.all([
        json(dir,'ipc',[...ipc.values()]),json(dir,'console',{errors,messages}),
        trace.stop({path:join(dir,'trace.zip')})
      ])
    }
  }}
}

export async function runScenario(name,scenario,{dir,hold}) {
  const browser=await chromium.launch({headless:!hold})
  const steps=[]
  try {
    const page=await browser.newPage({viewport:{width:1280,height:800}})
    page.setDefaultTimeout(6500)
    const recorder=await observe(page,dir)
    const step=async(title,action)=>{
      const entry={title,startedAt:new Date().toISOString()}
      steps.push(entry)
      console.log(steps.length+'. '+title)
      try {
        await action()
        entry.status='passed'
        await recorder.snapshot('step-'+steps.length)
      } catch(error) {
        Object.assign(entry,{status:'failed',message:error.message,expected:error.expected,actual:error.actual})
        throw error
      } finally { entry.elapsedMs=Date.now()-Date.parse(entry.startedAt) }
    }
    try {
      await scenario({page,step})
      if (recorder.errors.length) throw Error(recorder.errors.join('\n'))
      console.log('PASS',name)
    } finally {
      await json(dir,'steps',steps)
      await recorder.finish()
      if (hold && !page.isClosed()) {
        console.log('场景已保留，关闭浏览器窗口即可结束。')
        await page.waitForEvent('close',{timeout:0})
      }
    }
  } finally { await browser.close() }
}

// Existing standalone scripts each launch Chromium and call browser.close()
// in finally. Provide the same two methods and finish their recording first.
export async function launchBrowser(options) {
  const browser=await chromium.launch(options)
  const dir=process.env.PLY2_EVIDENCE
  let count=0
  const active=new Map()
  return {
    async newPage(options) {
      const page=await browser.newPage(options)
      if (!dir) return page
      const out=++count===1?dir:join(dir,'page-'+count)
      const recorder=await observe(page,out)
      active.set(page,recorder)
      page.on('close',()=>active.delete(page))
      return page
    },
    async closePage(page) {
      try { await active.get(page)?.finish() }
      finally { await page.close() }
    },
    async close() {
      try {
        for (const recorder of active.values()) await recorder.finish()
      } finally { await browser.close() }
    }
  }
}
