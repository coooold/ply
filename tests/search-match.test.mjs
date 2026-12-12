import assert from 'node:assert/strict'
import {test} from 'node:test'
import {matchSearch,parseLocation} from '../src/domain/searchMatch.ts'

test('prioritizes names, case, prefixes and word boundaries over loose matches',()=>{
  const results=['Search','search','SearchResults','ResultSearch','Research','SettingsEditorResults']
  const queries=['exact case','exact','prefix','word boundary','substring','initials']
  const scores=results.slice(0,-1).map(name=>matchSearch('Search',name).score)
  scores.push(matchSearch('ser','SettingsEditorResults').score)
  for(let i=1;i<scores.length;i++) assert.ok(scores[i]<scores[i-1],queries[i])
  assert.ok(matchSearch('search','SearchResults').score>matchSearch('search','App','src/search').score)
  assert.deepEqual(matchSearch('  ','编辑器'),{score:0,ranges:[]})
})

test('matches camel case, acronym boundaries and split file names',()=>{
  assert.deepEqual(matchSearch('NuPo','NumberPort').ranges,[[0,2],[6,8]])
  assert.deepEqual(matchSearch('HS','HTTPServer').ranges,[[0,1],[4,5]])
  assert.deepEqual(matchSearch('sf','search-files').ranges,[[0,1],[7,8]])
  assert.deepEqual(matchSearch('eS2','editorState2').ranges,[[0,1],[6,7],[11,12]])
  assert.equal(matchSearch('acv','archive'),undefined)
  assert.equal(matchSearch('npr','NumberPort'),undefined)
  assert.equal(matchSearch('ua','UserSessionManager'),undefined)
})

test('matches project paths, qualified symbols, and phrases across name and context',()=>{
  assert.deepEqual(matchSearch('domain\\sM.ts','searchMatch.ts','src/domain').ranges,[[0,1],[6,7],[11,14]])
  assert.deepEqual(matchSearch('domain/sM.ts','searchMatch.ts','src/domain/searchMatch.ts · Ply2').ranges,[[0,1],[6,7],[11,14]])
  assert.deepEqual(matchSearch('searchMatch.parseL','parseLocation','src/domain/searchMatch.ts').ranges,[[0,6]])
  assert.deepEqual(matchSearch('Editor#oF','Editor.openFile').ranges,[[0,8],[11,12]])
  assert.deepEqual(matchSearch('方案 版本','版本比较','技术方案').ranges,[[0,2]])
  assert.deepEqual(matchSearch('src/domain','searchMatch.ts','src/domain').ranges,[])
  assert.equal(matchSearch('src/missing/searchMatch.ts','searchMatch.ts','src/domain'),undefined)
  assert.equal(matchSearch('方案 日志','版本比较','技术方案'),undefined)
  assert.equal(matchSearch('folder2 result','SearchResult2.ts','src/folder3/SearchResult2.ts'),undefined)
})

test('matches wildcard patterns and returns UTF-16 indices for visible characters',()=>{
  assert.deepEqual(matchSearch('search*.ts','searchMatch.ts').ranges,[[0,6],[11,14]])
  assert.deepEqual(matchSearch('domain/*.ts','searchMatch.ts','src/domain/searchMatch.ts').ranges,[[11,14]])
  assert.deepEqual(matchSearch('*.ts','search.tsx'),undefined)
  assert.deepEqual(matchSearch('配置?.ts','配置🧩.ts').ranges,[[0,7]])
  assert.deepEqual(matchSearch('配置','🧩配置文件').ranges,[[2,4]])
  assert.deepEqual(matchSearch('next','İNext').ranges,[[1,5]])
})

test('parses one-based file positions and preserves unsupported suffixes',()=>{
  assert.deepEqual(parseLocation(' src\\main.ts:13:8 '),{query:'src\\main.ts',line:13,character:7})
  assert.deepEqual(parseLocation('C:\\app\\main.ts:123'),{query:'C:\\app\\main.ts',line:123})
  assert.deepEqual(parseLocation('main.ts(10,1)'),{query:'main.ts',line:10,character:0})
  assert.deepEqual(parseLocation('main.ts:10,3'),{query:'main.ts',line:10,character:2})
  assert.deepEqual(parseLocation('搜索 方案'),{query:'搜索 方案'})
  for(const query of ['main.ts:','main.ts:0','main.ts:1:0',':5','main.ts:99999999999999999']){
    assert.deepEqual(parseLocation(query),{query})
  }
})
