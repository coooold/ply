import {launchBrowser} from './diagnostics/evidence.mjs'
import assert from 'node:assert/strict'
import {openDesktop} from './desktop-fixture.mjs'

const browser=await launchBrowser()
try{
  const page=await browser.newPage({viewport:{width:1280,height:800}})
  page.setDefaultTimeout(4000)
  await openDesktop(page)
  await page.evaluate(()=>{
    const desktop=window.__TAURI__.core
    const original=desktop.invoke
    const statuses={
      js:{installed:false,canInstall:true,requirement:'需要 npm'},
      go:{installed:false,canInstall:false,requirement:'安装需要 Go 工具链'},
      php:{installed:true,canInstall:false,requirement:'需要 npm'}
    }
    let attempts=0
    desktop.invoke=async(method,args)=>{
      if(method==='lsp_status')return statuses
      if(method!=='install_lsp')return original(method,args)
      window.desktopCalls.push({method,args})
      if(attempts++===0){
        await new Promise((resolve,reject)=>{window.failLsp=()=>reject(Error('网络不可用'))})
      }
      statuses[args.language]={...statuses[args.language],installed:true}
      return statuses[args.language]
    }
  })

  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await click('设置')
  await click('LSP 语言支持')
  const js=page.getByRole('region',{name:'JavaScript / TypeScript'}),go=page.getByRole('region',{name:'Go'})
  const php=page.getByRole('region',{name:'PHP'})
  await js.getByText('未安装',{exact:true}).waitFor()
  await php.getByText('已安装',{exact:true}).waitFor()
  await go.getByText('安装需要 Go 工具链',{exact:true}).waitFor()
  assert.ok(await go.getByRole('button',{name:'安装'}).isDisabled())
  assert.ok(await page.getByRole('dialog',{name:'设置'}).evaluate(dialog=>dialog.getBoundingClientRect().bottom<=innerHeight))
  await js.getByRole('button',{name:'安装'}).click()
  await js.getByText('正在安装…').waitFor()
  assert.ok(await js.getByRole('button',{name:'安装'}).isDisabled())
  await click('编辑器')
  await click('LSP 语言支持')
  await js.getByText('正在安装…').waitFor()
  await click('关闭')
  await click('设置')
  await click('LSP 语言支持')
  await js.getByText('正在安装…').waitFor()
  await page.evaluate(()=>window.failLsp())
  await js.getByRole('alert').getByText(/网络不可用/).waitFor()
  await js.getByRole('button',{name:'重试安装'}).click()
  await js.getByText('已安装',{exact:true}).waitFor()
  assert.ok(await page.getByRole('button',{name:'保存设置',exact:true}).isDisabled())
  await click('关闭')
  await click('设置')
  await click('LSP 语言支持')
  await js.getByText('已安装',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.desktopCalls.filter(x=>x.method==='install_lsp').map(x=>x.args)),
    [{language:'js'},{language:'js'}])
  console.log('PASS LSP 设置检测、缺少环境、安装中、重试和重新打开')
}finally{await browser.close()}
