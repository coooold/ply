import assert from 'node:assert/strict'
import {test} from 'node:test'
import {languagePacks,validateLanguagePacks} from '../src/i18n/index.ts'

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
