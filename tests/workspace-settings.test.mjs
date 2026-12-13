import assert from 'node:assert/strict'
import test from 'node:test'
import {seed} from '../src/data/seed.ts'
import {flush,load,persist,saveConversationOptions,saveWorkspaceSettings} from '../src/platform/persistence.ts'

test('a failed language save can be retried without losing concurrent workspace edits',async()=>{
  const w=seed()
  w.chats.push({title:'原始会话',agent:'Codex',draft:'初始草稿',messages:[]})
  w.chat=0
  const writes=[]
  let stored={revision:0,data:JSON.stringify(w)}
  const started=Promise.withResolvers()
  const release=Promise.withResolvers()
  globalThis.window={__TAURI__:{core:{invoke:async(command,{expected,data})=>{
    if(command==='load')return stored
    assert.equal(command,'save')
    assert.equal(expected,stored.revision)
    writes.push(JSON.parse(data).settings.locale)
    if(writes.length===1)throw Error('temporary write failure')
    if(writes.length===2){started.resolve();await release.promise}
    stored={revision:expected+1,data}
    return stored.revision
  }}}}
  try{
    const prefs={locale:'en-US'}
    await assert.rejects(saveWorkspaceSettings(w,prefs,w.limit),/temporary write failure/)
    assert.equal(w.settings.locale,'zh-CN')
    assert.equal((await load()).settings.locale,'zh-CN')
    const retry=saveWorkspaceSettings(w,prefs,w.limit)
    await started.promise
    assert.equal(w.settings.locale,'zh-CN')
    w.chats[0].draft='并发更新的草稿 English'
    persist(w,assert.fail)
    release.resolve()
    await retry
    await flush()
    assert.equal(w.settings.locale,'en-US')
    assert.deepEqual(await load(),w)
    assert.deepEqual(writes,['en-US','en-US','en-US'])
  }finally{
    delete globalThis.window
  }
})

async function verifyStoppedSave(timing){
  const {flush,load,persist,saveConversationOptions}=await import(`../src/platform/persistence.ts?${timing}`)
  const w=seed()
  const channel={title:'会话',agent:'Codex',draft:'first',messages:[],
    composer:{agent:'Codex',model:'gpt-6.3-astra',effort:'medium',fast:false}}
  w.chats.push(channel)
  const maxSize=16*1024*1024
  const started=Promise.withResolvers()
  const release=Promise.withResolvers()
  const proposalStarted=Promise.withResolvers()
  const releaseProposal=Promise.withResolvers()
  const errors=[]
  let stored={revision:0,data:JSON.stringify(w)}
  globalThis.window={__TAURI__:{core:{invoke:async(command,{expected,data})=>{
    if(command==='load')return stored
    assert.equal(command,'save')
    assert.equal(expected,stored.revision)
    if(!expected){started.resolve();await release.promise}
    if(JSON.parse(data).chats[0].composer?.agent==='Claude'){
      proposalStarted.resolve()
      await releaseProposal.promise
    }
    if(Buffer.byteLength(data)>maxSize)throw Error('snapshot exceeds 16 MiB')
    stored={revision:expected+1,data}
    return stored.revision
  }}}}
  try{
    const report=error=>errors.push(error)
    await load()
    persist(w,report)
    await started.promise
    channel.draft='second valid draft'
    persist(w,report)
    let stopped=false
    const save=saveConversationOptions(w,channel,()=>{
      if(stopped)throw Error('stopped')
      return {agent:'Claude',model:'',effort:'',fast:false}
    })
    const oversizedDraft='x'.repeat(maxSize-Buffer.byteLength(JSON.stringify(w))+channel.draft.length+1)
    if(timing==='before proposal')channel.draft=oversizedDraft
    release.resolve()
    await proposalStarted.promise
    channel.draft=oversizedDraft
    persist(w,report)
    stopped=true
    releaseProposal.resolve()
    await assert.rejects(save,/^Error: stopped$/)
    await assert.rejects(flush(),/保存失败/)
    assert.equal(errors.length,1)
    assert.match(errors[0],/exceeds 16 MiB/)
    const reopenedModule=await import(`../src/platform/persistence.ts?reopen-after-cancel-${timing}`)
    const reopened=(await reopenedModule.load()).chats[0]
    assert.deepEqual(reopened.composer,channel.composer)
    assert.equal(reopened.composer.agent,'Codex')
    assert.equal(reopened.draft,'second valid draft')
    assert.equal(channel.draft,oversizedDraft)
  }finally{
    delete globalThis.window
  }
}

test('stopping an in-flight configuration save restores the most recent valid queued draft even when a later draft is oversized',async t=>{
  for(const timing of ['before proposal','after proposal'])await t.test(timing,()=>verifyStoppedSave(timing))
})
