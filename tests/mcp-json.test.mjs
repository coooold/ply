import assert from 'node:assert/strict'
import test from 'node:test'
import {MAX_SERVERS,formatMcpJson,parseMcpJson} from '../src/domain/extensions.ts'

const parse=(value,existing=[],editing)=>parseMcpJson(JSON.stringify(value),existing,editing)
const stdio=(name,extra={})=>({name,enabled:false,command:'npx',args:[],url:'',...extra})
const http=(name,extra={})=>({name,enabled:false,command:'',args:[],url:'https://example.test/mcp',...extra})

test('导入常见 MCP JSON 外观和字段别名',()=>{
  const local={command:'npx',args:['-y','@example/mcp'],env:{MODE:'local'}}
  const expected=stdio('local',{args:local.args,env:local.env})
  const remote=http('remote',{headers:{Authorization:'Bearer example'},enabled:true})
  const cases=[
    ['桌面客户端 mcpServers',{mcpServers:{local}},[expected]],
    ['VS Code servers',{inputs:[],servers:{local}},[expected]],
    ['下划线包装',{mcp_servers:{local}},[expected]],
    ['裸名称映射（名称可为 servers）',{servers:local},[{...expected,name:'servers'}]],
    ['单服务缺名',{command:'npx'},[stdio('mcp-server')]],
    ['服务数组及字段别名',[
      {name:'local',cmd:'npx',arguments:local.args,environment:local.env},
      {name:'remote',endpoint:remote.url,http_headers:remote.headers,disabled:false}
    ],[expected,remote]]
  ]
  for(const [label,input,servers] of cases)assert.deepEqual(parse(input),servers,label)
})

test('新增时为缺名服务分配唯一名称，已指定名称仍不可重复',()=>{
  const prior=[stdio('MCP-Server')]
  assert.deepEqual(parse([{command:'npx'},{name:'mcp-server-2',command:'npx'},{command:'npx'}],prior),[
    stdio('mcp-server-3'),stdio('mcp-server-2'),stdio('mcp-server-4')
  ])
  assert.throws(()=>parse({mcpServers:{one:{command:'npx'},ONE:{command:'npx'}}}),/名称重复/)
  assert.throws(()=>parse({name:' mcp-server ',command:'npx'},prior),/名称重复/)
})

test('编辑 JSON 能往返环境变量和请求头，不改变原启用状态',()=>{
  const local=stdio('local',{env:{MODE:'local'},enabled:true})
  const remote=http('remote',{headers:{Authorization:'Bearer example','X-Label':'a\t示例'}})
  const existing=[local,remote]
  for(const server of existing)assert.deepEqual(parseMcpJson(formatMcpJson(server),existing,server),[server])
  assert.deepEqual(parse({url:remote.url,headers:remote.headers,enabled:false},existing,local),[
    {...remote,name:'local',enabled:true}
  ])
  assert.throws(()=>parse({mcpServers:{local:{command:'npx'},other:{command:'npx'}}},existing,local),/只能保存一个/)
  assert.deepEqual(existing,[local,remote])
})

test('不可导入原生无法执行的传输字段，也不能越过求和后的配置上限',()=>{
  const cases=[
    ['环境变量值类型',{command:'npx',env:{MODE:1}},/字符串/],
    ['非法环境变量名称',{command:'npx',env:{'A=B':'1'}},/无效的环境变量/],
    ['环境变量值含 NUL',{command:'npx',env:{MODE:'a\0b'}},/无效的环境变量/],
    ['STDIO 请求头',{command:'npx',headers:{Authorization:'example'}},/不能配置 HTTP 请求头/],
    ['HTTP 环境变量',{url:'https://example.test/mcp',env:{MODE:'local'}},/不能配置环境变量/],
    ['混合 transport',{url:'https://example.test/mcp',command:'npx'},/HTTP\(S\) 地址/],
    ['非法请求头名称',{url:'https://example.test/mcp',headers:{'bad name':'example'}},/无效的 HTTP 请求头/],
    ['请求头值含换行',{url:'https://example.test/mcp',headers:{Authorization:'a\r\nb'}},/无效的 HTTP 请求头/],
    ['请求头名称忽略大小写',{url:'https://example.test/mcp',headers:{Authorization:'a',authorization:'b'}},/请求头名称重复/]
  ]
  for(const [label,input,error] of cases)assert.throws(()=>parse(input),error,label)
  assert.throws(()=>parseMcpJson('{broken',[]),/有效的 MCP JSON/)
  const full=Array.from({length:MAX_SERVERS},(_,index)=>stdio('server-'+index))
  assert.throws(()=>parse({command:'npx'},full),/最多添加/)
  assert.throws(()=>parse({command:'npx',env:{OTHER:'a'.repeat(4096)}},[
    stdio('large',{env:{DATA:'b'.repeat(4096)}})
  ]),/8 KiB/)
})
