export type SkillEntry={name:string,description:string,content:string,files:string[]}
export type SkillCatalog={builtin:SkillEntry[],custom:SkillEntry[]}
export type Server={name:string,command:string,args:string[],url:string,enabled:boolean}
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
  for(const [i,{name,command,args,url}] of servers.entries()){
    const prefix=`第 ${i+1} 个 MCP 服务`
    if(!/^[A-Za-z0-9_-]{1,48}$/.test(name))return serverError(prefix+'的名称限 1–48 位英文字母、数字、下划线或短横线')
    if(names.has(name.toLowerCase()))return serverError(prefix+'名称重复')
    names.add(name.toLowerCase())
    if(url){
      if(command||args.length||!validAddress(url))return serverError(prefix+'需填写有效的 HTTP(S) 地址，请勿内嵌账号密码')
    }else if(!command)return serverError(prefix+'需填写启动命令或 HTTP(S) 地址')
    else if([command,...args].some(value=>control.test(value)))return serverError(prefix+'的命令和参数不能包含控制字符')
  }
  if(bytes(JSON.stringify(servers))>MAX_SERVER_BYTES)return serverError('MCP 配置合计不能超过 8 KiB')
}
