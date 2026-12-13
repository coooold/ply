import {createHash,randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync} from 'node:fs'
import {basename,join} from 'node:path'
import {install} from './job.mjs'

// Every worker receives a private tree. Idle trees move within this job's
// volume, so no concurrent command sees another worker's node_modules.
export function dependencyKey(cwd,env=process.env) {
  const hash=createHash('sha256')
  for(const path of ['package.json','package-lock.json','.npmrc']){
    const file=join(cwd,path)
    hash.update(path+'\0').update(existsSync(file)?readFileSync(file):'').update('\0')
  }
  return hash.update(JSON.stringify([process.platform,process.arch,process.version,
    env.npm_config_user_agent,env.NODE_ENV,env.npm_config_omit,env.npm_config_ignore_scripts])).digest('hex')
}

export function executionEnv(job) {
  return {PLY2_VERIFY_CACHE_DIR:join(job.root,'.cache','validation')}
}

export async function withDependencies(job,cwd,run,prepare=install) {
  if(!existsSync(join(cwd,'package-lock.json'))) return run()
  const key=dependencyKey(cwd)
  const role=/^(before|v)-/.test(basename(cwd))?'verification':'agent'
  const pool=join(job.dir,'deps',role,key)
  mkdirSync(pool,{recursive:true})
  const modules=join(cwd,'node_modules')
  // A previous interrupted lease may have left an incomplete tree. npm ci
  // below replaces it before a resumed stage is allowed to run.
  let reused=false
  for(const entry of existsSync(modules)?[]:readdirSync(pool)){
    try{renameSync(join(pool,entry),modules);reused=true;break}
    catch(error){if(!['ENOENT','EPERM','EBUSY','EACCES'].includes(error.code)) throw error}
  }
  if(reused) job.event('dependencies','复用 '+key.slice(0,12))
  else await prepare(job,cwd)
  // Return only a completed installation. Agents can modify their own
  // manifest during a turn; such a tree must never satisfy the original key.
  const lock=join(modules,'.package-lock.json')
  const stamp=existsSync(lock)?readFileSync(lock):undefined
  try{return await run()}
  finally{
    try{
      if(stamp && dependencyKey(cwd)===key && existsSync(lock) && readFileSync(lock).equals(stamp)){
        renameSync(modules,join(pool,randomUUID()))
      }
    }catch(error){job.event('dependencies','回收失败 '+error.message)}
  }
}
