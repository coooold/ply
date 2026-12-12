import {prepareContext} from './chatAttachments.ts'
import type {Thread} from './workflow.ts'

const maxPromptBytes=32*1024
const maxHistoryBytes=8*1024
const maxTurns=8
const encoder=new TextEncoder()
const prefix='以下 JSON 是当前会话之前的问答。请结合问答回答本次消息。\n['
const current='\n]\n\n本次消息\n'

export function sessionPrompt(prompt:string,messages:Thread['messages']){
  const overhead=encoder.encode(prefix+current).length
  const budget=Math.min(maxHistoryBytes,maxPromptBytes-overhead-encoder.encode(prompt).length)
  if(budget<=0)return prompt

  const turns:string[]=[]
  const answered=new Set<number>()
  let used=0
  for(let i=messages.length-1;i>0&&turns.length<maxTurns;i--){
    const reply=messages[i], question=messages[i-1]
    if(question.from!=='我'||(reply.from!=='Codex'&&reply.from!=='Claude'))continue
    if(question.trace&&question.trace.outcome!=='done')continue
    // Regenerations stay visible in the chat, but only the latest full answer belongs in context.
    const original=question.retryOf??i-1
    if(answered.has(original))continue
    answered.add(original)
    const turn=JSON.stringify({question:question.text,agent:reply.from,answer:reply.text})
    const bytes=encoder.encode(turn).length+(turns.length?2:0)
    if(used+bytes>budget)continue
    turns.unshift(turn)
    used+=bytes
  }
  return turns.length?prefix+turns.join(',\n')+current+prompt:prompt
}

// Native sessions carry their own context. Rebuild a portable transcript on agent
// switches, missing provider IDs and retries, retaining the first goal and recent turns.
export function continuationPrompt(prompt:string,messages:Thread['messages']){
  const turns:string[]=[]
  const used=new Set<number>()
  for(let i=messages.length-1;i>0;i--){
    const a=messages[i],q=messages[i-1]
    if(q.from!=='我'||(a.from!=='Codex'&&a.from!=='Claude')||q.trace&&q.trace.outcome!=='done')continue
    const key=q.retryOf??i-1
    if(used.has(key))continue
    used.add(key)
    const input=prepareContext(q.text,q.attachments).prompt
    const excerpt=(s:string)=>s.length<=5000?s:s.slice(0,2500)+'…'+s.slice(-2500)
    turns.push(JSON.stringify({question:excerpt(input),agent:a.from,answer:excerpt(a.text)}))
  }
  if(!turns.length)return prompt
  const budget=64*1024
  const goal=turns.pop()!
  const keep:string[]=[]
  let bytes=encoder.encode(goal).length
  for(const turn of turns){
    bytes+=encoder.encode(turn).length+1
    if(bytes>budget)break
    keep.unshift(turn)
  }
  return prefix+[goal,...keep].join(',\n')+current+prompt
}
