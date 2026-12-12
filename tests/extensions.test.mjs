import assert from 'node:assert/strict'
import test from 'node:test'
import {extensionError,normalizeExtensions,MAX_SKILL_BYTES,MAX_SERVER_BYTES} from '../src/domain/extensions.ts'

const skill={enabled:true,name:' Review ',content:'  # 审查\n\t核对接口\n'}
const local={enabled:false,name:'docs',command:' node ',args:['带 空格的路径','  '],url:''}
const remote={enabled:true,name:'docs-http',command:'',args:[],url:'https://example.org/mcp'}
const validate=(skills,servers)=>extensionError(normalizeExtensions({skills,servers}))?.kind

test('全局配置只清理字段边缘，保留 Markdown 及每个独立参数',()=>{
  const data=normalizeExtensions({skills:[skill],servers:[local,remote]})
  assert.equal(extensionError(data),undefined)
  assert.deepEqual(data.skills[0],{...skill,name:'Review'})
  assert.deepEqual(data.servers[0],{...local,command:'node'})
  assert.equal(validate([skill,{...skill,name:'review'}],[]),'skills')
  assert.equal(validate([],[local,{...remote,name:'DOCS'}]),'servers')
  assert.equal(validate([{...skill,name:'docs'}],[local]),undefined)
})

test('全局扩展按 UTF-8 字节校验，拒绝无效地址、混合传输和控制字符',()=>{
  assert.equal(validate([{...skill,content:'a'.repeat(MAX_SKILL_BYTES)}],[]),undefined)
  assert.equal(validate([{...skill,content:'中'.repeat(Math.ceil(MAX_SKILL_BYTES/3))}],[]),'skills')
  assert.equal(validate([],[{...local,args:['a'.repeat(MAX_SERVER_BYTES)]}]),'servers')
  for(const url of ['file:///tmp/a','https://','http:///host','https://@host','https://key:pass@host','http://a b','https://a\\b']){
    assert.equal(validate([],[{...remote,url}]),'servers',url)
  }
  assert.equal(validate([],[{...remote,url:'http://[::1]:8080/mcp'}]),undefined)
  assert.equal(validate([],[{...remote,command:'node'}]),'servers')
  assert.equal(validate([],[{...local,args:['a\nb']}]),'servers')
  assert.equal(validate([{...skill,content:'a\0b'}],[]),'skills')
})
