export type SkillEntry={name:string,description:string,content:string,files:string[]}
export type SkillCatalog={builtin:SkillEntry[],custom:SkillEntry[]}
export type Server={name:string,command:string,args:string[],url:string,enabled:boolean,env?:Record<string,string>,headers?:Record<string,string>}
export type Extensions={servers:Server[],skillRepository?:string}
export type ExtensionSnapshot={revision:number,config:Extensions}
export type SkillRepositorySyncOutcome=
  | {status:'success'}
  | {status:'failed',message:string}
  | {status:'superseded'}
export type SkillRepositorySyncResult={snapshot:ExtensionSnapshot,outcome:SkillRepositorySyncOutcome}

export const MAX_SERVERS=16
export const MAX_SERVER_BYTES=8*1024
const bytes=(text:string)=>new TextEncoder().encode(text).length
const control=/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

export function normalizeExtensions({servers,skillRepository}:Extensions):Extensions{
  return {
    servers:servers.map(server=>({...server,name:server.name.trim(),command:server.command.trim(),url:server.url.trim()})),
    ...(skillRepository===undefined?{}:{skillRepository:skillRepository.trim()})
  }
}

function validAddress(url:string){
  const authority=url.match(/^https?:\/\/([^/\\?#\s]+)/i)?.[1]
  if(!authority||authority.includes('@')||/[\s\\]/.test(url)||control.test(url))return false
  try{
    const address=new URL(url)
    return !!address.hostname&&!address.username&&!address.password
  }catch{return false}
}
export function extensionError({servers}:Extensions):{kind:'servers',message:string}|undefined{
  const serverError=(message:string)=>({kind:'servers' as const,message})
  const names=new Set<string>()
  if(servers.length>MAX_SERVERS)return serverError('最多添加 '+MAX_SERVERS+' 个 MCP 服务')
  for(const [i,{name,command,args,url,env,headers}] of servers.entries()){
    const prefix=`第 ${i+1} 个 MCP 服务`
    if(!/^[A-Za-z0-9_-]{1,48}$/.test(name))return serverError(prefix+'的名称限 1–48 位英文字母、数字、下划线或短横线')
    if(names.has(name.toLowerCase()))return serverError(prefix+'名称重复')
    names.add(name.toLowerCase())
    if(url){
      if(command||args.length||!validAddress(url))return serverError(prefix+'需填写有效的 HTTP(S) 地址，请勿内嵌账号密码')
      if(env&&Object.keys(env).length)return serverError(prefix+'的 HTTP 连接不能配置环境变量')
      const headerNames=new Set<string>()
      for(const [key,value] of Object.entries(headers??{})){
        if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)||control.test(value.replaceAll("\t","")))
          return serverError(prefix+'包含无效的 HTTP 请求头')
        if(headerNames.has(key.toLowerCase()))return serverError(prefix+'的 HTTP 请求头名称重复')
        headerNames.add(key.toLowerCase())
      }
    }else{
      if(!command)return serverError(prefix+'需填写启动命令或 HTTP(S) 地址')
      if([command,...args].some(value=>control.test(value)))return serverError(prefix+'的命令和参数不能包含控制字符')
      if(headers&&Object.keys(headers).length)return serverError(prefix+'的 STDIO 连接不能配置 HTTP 请求头')
      if(Object.entries(env??{}).some(([key,value])=>!key||key.includes('=')||control.test(key)||value.includes('\0')))
        return serverError(prefix+'包含无效的环境变量')
    }
  }
  if(bytes(JSON.stringify(servers))>MAX_SERVER_BYTES)return serverError('MCP 配置合计不能超过 8 KiB')
}

type JsonObject=Record<string,unknown>
const object=(value:unknown):value is JsonObject=>!!value&&typeof value==='object'&&!Array.isArray(value)
const commandKeys=['command','cmd','executable']
const addressKeys=['url','endpoint','serverUrl','server_url']
const connectionKeys=[...commandKeys,...addressKeys]
const service=(value:JsonObject)=>connectionKeys.some(key=>Object.hasOwn(value,key)&&!object(value[key]))
function field(value:JsonObject,keys:string[]){
  const key=keys.find(key=>Object.hasOwn(value,key))
  if(key!==undefined)return value[key]
}

function parseService(value:unknown,name:string|undefined,editing?:Server):Server{
  if(!object(value))throw new Error('MCP 服务配置必须是 JSON 对象')
  function string(label:string,input:unknown):string{
    if(input===undefined)return ''
    if(typeof input!=='string')throw new Error(label+'必须是字符串')
    return input.trim()
  }
  function strings(label:string,input:unknown):Record<string,string>|undefined{
    if(input===undefined)return
    if(!object(input)||Object.values(input).some(value=>typeof value!=='string'))
      throw new Error(label+'必须是键和值均为字符串的 JSON 对象')
    return input as Record<string,string>
  }
  const args=field(value,['args','arguments'])
  if(args!==undefined&&(!Array.isArray(args)||args.some(arg=>typeof arg!=='string')))
    throw new Error('MCP 启动参数必须是字符串数组')
  const env=strings('MCP 环境变量',field(value,['env','environment','envVars','env_vars','environmentVariables']))
  const headers=strings('MCP 请求头',field(value,['headers','http_headers','httpHeaders']))
  let enabled:unknown=editing?.enabled??false
  if(!editing){
    if(Object.hasOwn(value,'enabled'))enabled=value.enabled
    else if(Object.hasOwn(value,'disabled'))enabled=typeof value.disabled==='boolean'?!value.disabled:value.disabled
  }
  if(typeof enabled!=='boolean')throw new Error('MCP 启用状态必须是布尔值')
  if(name!==undefined&&!name.trim())throw new Error('MCP 服务名称不能为空')
  return {
    name:(name===undefined?string('MCP 名称',value.name):name.trim())||editing?.name.trim()||'',
    command:string('MCP 启动命令',field(value,commandKeys)),
    args:args??[],
    url:string('MCP 地址',field(value,addressKeys)),
    enabled,
    ...(env&&Object.keys(env).length?{env}:{}),
    ...(headers&&Object.keys(headers).length?{headers}:{})
  }
}

export function parseMcpJson(text:string,existing:Server[],editing?:Server):Server[]{
  let input:unknown
  try{input=JSON.parse(text.trim())}catch{throw new Error('请输入有效的 MCP JSON 配置')}
  if(object(input)&&!service(input)){
    const root=input
    const wrapper=['mcpServers','mcp_servers','servers'].find(key=>{
      const value=root[key]
      return Object.hasOwn(root,key)&&!(object(value)&&service(value))
    })
    if(wrapper!==undefined)input=root[wrapper]
  }
  const entries:[string|undefined,unknown][]=Array.isArray(input)?input.map(value=>[undefined,value]):
    object(input)?(service(input)?[[undefined,input]]:Object.entries(input)):[]
  if(!entries.length)throw new Error('JSON 中没有 MCP 服务配置')
  if(editing&&entries.length!==1)throw new Error('编辑时只能保存一个 MCP 服务')
  const index=editing?existing.findIndex(server=>server.name.trim().toLowerCase()===editing.name.trim().toLowerCase()):-1
  const servers=entries.map(([name,value])=>parseService(value,name,editing))
  const names=new Set([...existing.filter((_,i)=>i!==index),...servers].map(server=>server.name.trim().toLowerCase()))
  let number=1
  for(const server of servers){
    if(server.name)continue
    let name='mcp-server'
    while(names.has(name))name='mcp-server-'+(++number)
    names.add(name)
    server.name=name
  }
  const combined=[...existing]
  combined.splice(index<0?combined.length:index,index<0?0:1,...servers)
  const error=extensionError(normalizeExtensions({servers:combined}))
  if(error)throw new Error(error.message)
  return servers
}

export function formatMcpJson({name,command,args,url,env,headers}:Server):string{
  const connection=url?{url,headers}:{command,args,env}
  return JSON.stringify({mcpServers:{[name]:connection}},null,2)
}
