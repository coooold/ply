import assert from 'node:assert/strict'
import test from 'node:test'
import {normalizeExtensions} from '../src/domain/extensions.ts'

test('保存时保留 Skill 仓库地址，清空地址可显式停用',()=>{
  const extensions={servers:[]}
  const legacy={...extensions,skills:[{name:'Routines',content:'Skill 正文',enabled:true}]}
  assert.deepEqual(normalizeExtensions(legacy),extensions)
  for(const [input,skillRepository] of [
    [' git@github.com:org/skills.git ','git@github.com:org/skills.git'],
    ['   ','']
  ]){
    assert.deepEqual(normalizeExtensions({...extensions,skillRepository:input}),{...extensions,skillRepository})
  }
})
