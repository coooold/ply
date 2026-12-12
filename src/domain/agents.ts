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
export type Effort=(typeof efforts)[Agent][number]
export type AgentOptions={agent:Agent,model:string,effort:Effort,fast:boolean}

export function defaultAgentOptions(agent:Agent,model=agent==='Codex'?defaultCodexModel:''):AgentOptions{
  return {agent,model,effort:'medium',fast:false}
}

export function supportsFast({agent,model}:AgentOptions){
  return agent==='Codex'||['opus','claude-opus-5-5','claude-opus-5'].includes(model)
}
