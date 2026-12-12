import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {ask,cancelAsk} from '../src/platform/persistence.ts'

test('desktop agent progress and cancellation remain scoped to a registered run',async()=>{
  const calls=[]
  const pending=new Map()
  globalThis.window={__TAURI__:{core:{
    Channel:class {},
    invoke:async(command,args)=>{
      calls.push({command,args})
      if(command==='cancel_ask')return
      const response=Promise.withResolvers()
      pending.set(args.runId,{...response,events:args.events})
      return response.promise
    }
  }}}
  try{
    const firstEvents=[],secondEvents=[]
    const first=ask('Codex','first',undefined,undefined,{}, {runId:'first',onEvent:event=>firstEvents.push(event)})
    const second=ask('Claude','second',undefined,undefined,{}, {runId:'second',onEvent:event=>secondEvents.push(event)})
    const stop=cancelAsk('first')
    const firstRun=pending.get('first'),secondRun=pending.get('second')

    secondRun.events.onmessage({type:'ready'})
    await Promise.resolve()
    assert.deepEqual(calls.map(call=>call.command),['ask','ask'])

    firstRun.events.onmessage({type:'ready'})
    const firstAction={id:'action',title:'读取文件',status:'running'}
    const secondText={type:'text',text:'第二个会话的回复'}
    firstRun.events.onmessage(firstAction)
    secondRun.events.onmessage(secondText)
    await stop
    assert.deepEqual(firstEvents,[firstAction])
    assert.deepEqual(secondEvents,[secondText])
    assert.deepEqual(calls.at(-1),{command:'cancel_ask',args:{runId:'first'}})

    const stopped=assert.rejects(first,/已停止生成/)
    const partialText={type:'text',text:'停止前生成的内容'}
    const stoppedAction={...firstAction,status:'failed'}
    firstRun.resolve({result:{Err:'已停止生成'},events:[[0,firstAction],[2,partialText],[3,stoppedAction]]})
    secondRun.resolve('完成')
    await stopped
    firstRun.events.onmessage(partialText)
    assert.deepEqual(firstEvents,[firstAction,partialText,stoppedAction])
    assert.equal(await second,'完成')
    await cancelAsk('second')
    assert.equal(calls.length,3)
  }finally{
    delete globalThis.window
  }
})
