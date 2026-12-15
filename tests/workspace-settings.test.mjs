import assert from 'node:assert/strict'
import test from 'node:test'
import {seed} from '../src/data/seed.ts'
import {EDITOR_THEMES,resolveEditorTheme} from '../src/domain/editorThemes.ts'
import {sessionEditor} from '../src/domain/sessionEditor.ts'
import {flush,load,persist,saveWorkspaceSettings} from '../src/platform/persistence.ts'

test('the editor theme directory exposes ordered choices with stable settings values',()=>{
  assert.deepEqual(EDITOR_THEMES,[
    {id:'dark',label:'深色',dark:true},
    {id:'light',label:'浅色',dark:false},
    {id:'midnight',label:'午夜蓝',dark:true},
    {id:'warm-light',label:'暖白',dark:false},
    {id:'high-contrast-dark',label:'高对比深色',dark:true},
  ])
  for(const {id} of EDITOR_THEMES)assert.equal(resolveEditorTheme(id),id)
})

test('workspace load restores saved editor themes and defaults when the saved theme is unavailable',async t=>{
  const {load}=await import('../src/platform/persistence.ts?editor-theme-load')
  const w=seed()
  const draft='unsent draft'
  const fileDraft='const unsaved = true'
  const project={name:'Project',root:'C:/fixtures/project'}
  w.chats.push({title:'Conversation',agent:'Codex',draft,messages:[],projects:[project],
    editor:{active:0,tabs:[{...project,path:'src/sample.ts',draft:fileDraft}]}})
  w.chat=0
  let stored
  globalThis.window={__TAURI__:{core:{invoke:async(command)=>{
    assert.equal(command,'load')
    return stored
  }}}}
  try{
    const cases=[
      {name:'original dark',theme:'dark',expected:'dark'},
      {name:'original light',theme:'light',expected:'light'},
      {name:'midnight',theme:'midnight',expected:'midnight'},
      {name:'warm light',theme:'warm-light',expected:'warm-light'},
      {name:'high contrast dark',theme:'high-contrast-dark',expected:'high-contrast-dark'},
      {name:'older workspace missing a theme',theme:undefined,expected:'dark'},
      {name:'unknown theme',theme:'unknown-theme',expected:'dark'},
    ]
    for(const {name,theme,expected} of cases)await t.test(name,async()=>{
      stored={revision:1,data:JSON.stringify({...w,settings:{...w.settings,editorTheme:theme}})}
      const reopened=await load()
      assert.equal(reopened.settings.editorTheme,expected)
      assert.equal(reopened.chats[reopened.chat].draft,draft)
      assert.equal(sessionEditor(reopened).documentPath?.draft,fileDraft)
    })
  }finally{
    delete globalThis.window
  }
})

test('a failed settings save can be retried without losing concurrent workspace edits',async()=>{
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
    const {locale,editorTheme}=JSON.parse(data).settings
    writes.push({locale,editorTheme})
    if(writes.length===1)throw Error('temporary write failure')
    if(writes.length===2){started.resolve();await release.promise}
    stored={revision:expected+1,data}
    return stored.revision
  }}}}
  try{
    const originalSettings={locale:'zh-CN',editorTheme:'dark'}
    const prefs={locale:'en-US',editorTheme:'midnight'}
    const knowledge={...w.knowledge,"/projects/shop":"沿用项目交付流程"}
    const before=w.knowledge
    await assert.rejects(saveWorkspaceSettings(w,prefs,w.limit,knowledge),/temporary write failure/)
    assert.partialDeepStrictEqual(w.settings,originalSettings)
    assert.partialDeepStrictEqual((await load()).settings,originalSettings)
    assert.deepEqual(w.knowledge,before)
    const retry=saveWorkspaceSettings(w,prefs,w.limit,knowledge)
    await started.promise
    assert.partialDeepStrictEqual(w.settings,originalSettings)
    w.chats[0].draft='并发更新的草稿 English'
    persist(w,assert.fail)
    release.resolve()
    await retry
    await flush()
    assert.partialDeepStrictEqual(w.settings,prefs)
    assert.deepEqual(await load(),w)
    assert.deepEqual(w.knowledge,knowledge)
    assert.deepEqual(writes,[prefs,prefs,prefs])
  }finally{
    delete globalThis.window
  }
})

test('a stopped configuration save keeps the latest valid pending draft when a newer draft exceeds the size limit',async()=>{
  const {flush,load,persist,saveConversationOptions}=await import('../src/platform/persistence.ts?stopped-save')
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
    channel.draft=oversizedDraft
    release.resolve()
    await proposalStarted.promise
    persist(w,report)
    stopped=true
    releaseProposal.resolve()
    await assert.rejects(save,/^Error: stopped$/)
    await assert.rejects(flush(),/保存失败/)
    assert.equal(errors.length,1)
    assert.match(errors[0],/exceeds 16 MiB/)
    const reopenedModule=await import('../src/platform/persistence.ts?reopen-after-cancel')
    const reopened=(await reopenedModule.load()).chats[0]
    assert.deepEqual(reopened.composer,channel.composer)
    assert.equal(reopened.composer.agent,'Codex')
    assert.equal(reopened.draft,'second valid draft')
    assert.equal(channel.draft,oversizedDraft)
  }finally{
    delete globalThis.window
  }
})
