export const agents=['Codex','Claude'] as const
export type Agent=typeof agents[number]
export const defaultCodexModel='gpt-6.3-astra'

export const models={
  Codex:[
    {id:defaultCodexModel,label:'GPT-6.3 Astra'},
    {id:'gpt-6.2-sol',label:'GPT-6.2 Sol'},
    {id:'gpt-6.1-terra',label:'GPT-6.1 Terra'},
    {id:'gpt-6-luna',label:'GPT-6 Luna'}
  ],
  Claude:[
    {id:'opus',label:'Claude Opus'},
    {id:'sonnet',label:'Claude Sonnet'},
    {id:'haiku',label:'Claude Haiku'}
  ]
}

export const efforts={
  Codex:['low','medium','high','xhigh','max'],
  Claude:['low','medium','high','xhigh','max','ultracode']
} as const
export type Effort=(typeof efforts)[Agent][number] | 'none' | 'minimal' | 'ultra'
export type AgentOptions={agent:Agent,model:string,effort?:Effort,fast:boolean}

export function defaultAgentOptions(agent:Agent,model=agent==='Codex'?defaultCodexModel:''):AgentOptions{
  return {agent,model,effort:'medium',fast:false}
}

export function supportsFast({agent,model}:AgentOptions){
  return agent==='Codex'||claudeFastModels.includes(model)
}

const claudeFastModels=['opus','claude-opus-5-5','claude-opus-5']
const legacyCodexEfforts=['none','minimal','ultra'] as const
type ConversationDefaults={agent:Agent,model?:string,composer?:AgentOptions}

export function defaultsFor(channel:ConversationDefaults,agent:Agent){
  return defaultAgentOptions(agent,agent===channel.agent?channel.model||undefined:undefined)
}

export function conversationOptions(channel:ConversationDefaults):AgentOptions{
  return normalizeOptions(channel.composer??defaultsFor(channel,channel.agent))
}

function normalizeOptions(options:AgentOptions):AgentOptions{
  return {...options,fast:options.fast===true&&supportsFast(options)}
}

export function applyConversationOptions(channel:ConversationDefaults,patch:Partial<AgentOptions>):AgentOptions{
  const current=conversationOptions(channel)
  const base=patch.agent&&patch.agent!==current.agent?defaultsFor(channel,patch.agent):current
  return normalizeOptions({...base,...patch})
}

export function conversationOptionChoices(channel:ConversationDefaults){
  const current=conversationOptions(channel)
  function choicesFor(agent:Agent){
    const fallback=defaultsFor(channel,agent)
    const modelIds=new Set(['',...models[agent].map(model=>model.id),fallback.model])
    if(agent==='Claude')claudeFastModels.forEach(model=>modelIds.add(model))
    if(current.agent===agent)modelIds.add(current.model)
    const effortIds=agent==='Codex'?[...efforts.Codex,...legacyCodexEfforts]:[...efforts.Claude]
    return {models:[...modelIds],efforts:effortIds,defaults:fallback}
  }
  return {Codex:choicesFor('Codex'),Claude:choicesFor('Claude')}
}

export function updateConversationOptions(channel:ConversationDefaults,patch:Record<string,unknown>):
  {options:AgentOptions}|{error:'fields'|'agent'|'model'|'effort'}{
  const keys=Object.keys(patch)
  if(!keys.length||keys.some(key=>key!=='agent'&&key!=='model'&&key!=='effort'))return {error:'fields'}
  const current=conversationOptions(channel)
  if(Object.hasOwn(patch,'agent')&&patch.agent!=='Codex'&&patch.agent!=='Claude')return {error:'agent'}
  const agent=patch.agent==='Codex'||patch.agent==='Claude'?patch.agent:current.agent
  const choices=conversationOptionChoices(channel)[agent]
  const options:Partial<AgentOptions>={agent}
  if(Object.hasOwn(patch,'model')){
    if(typeof patch.model!=='string'||!choices.models.includes(patch.model))return {error:'model'}
    options.model=patch.model
  }
  if(Object.hasOwn(patch,'effort')){
    const effort=choices.efforts.find(value=>value===patch.effort)
    if(!effort&&patch.effort!=='')return {error:'effort'}
    options.effort=effort
  }
  return {options:applyConversationOptions(channel,options)}
}
