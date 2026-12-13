import assert from 'node:assert/strict'
import {test} from 'node:test'
import {attachmentDisplayName,isUnnamedImage} from '../src/domain/chatAttachments.ts'
import {createI18n,languagePacks,validateLanguagePacks} from '../src/i18n/index.ts'

test('falls back to Simplified Chinese for an invalid language code',()=>{
  const {locale,t}=createI18n('invalid_locale')
  assert.equal(locale,'zh-CN')
  assert.equal(t('common.save'),'保存')
})

test('validates bundled packs and identifies the locale and key of incomplete translations',()=>{
  assert.deepEqual(validateLanguagePacks(languagePacks),[])

  const packs=languagePacks.map(pack=>{
    if(pack.locale!=='en-US') return pack
    const messages={...pack.messages,'common.project':'Project {title}',
      'chat.requests':{one:'{total} request',other:'{count} requests'}}
    delete messages['common.save']
    return {...pack,messages}
  })

  const diagnostics=validateLanguagePacks(packs)
  for(const key of ['common.save','common.project','chat.requests']){
    assert.ok(diagnostics.some(diagnostic=>diagnostic.includes('en-US')&&diagnostic.includes(key)),diagnostics.join('\n'))
  }
})

test('the legacy clipboard fallback name does not establish that an image was unnamed',()=>{
  const legacy={id:'image',kind:'image',name:'剪贴板图片',mediaType:'image/png',size:4}
  assert.equal(isUnnamedImage(legacy),false)
  assert.equal(isUnnamedImage({...legacy,unnamed:false}),false)
  assert.equal(isUnnamedImage({...legacy,unnamed:true}),true)
  const {t}=createI18n('en-US')
  const clipboardLabel=()=>t('chat.clipboardImage')
  assert.equal(attachmentDisplayName(legacy,clipboardLabel),'剪贴板图片')
  assert.equal(attachmentDisplayName({...legacy,unnamed:true},clipboardLabel),'Clipboard image')
})
