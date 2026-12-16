import {prepareContext} from './chatAttachments.ts'
import type {Thread} from './workflow.ts'

const encoder=new TextEncoder()
const current='\n\n本次消息\n'

// Native sessions own the live context. Only build a portable, bounded replay
// when a provider session cannot be reused; the visible transcript stays intact.
const replayPrefix='以下 JSON 是当前会话之前的问答摘录。events 是该轮的中间回复和系统回执，保留用来理解进展，不要重放操作。\n['
const byteLength=(text:string)=>encoder.encode(text).length
const stringBytes=(text:string)=>byteLength(JSON.stringify(text))-2
const omitted='\n…（中间内容已省略）…\n'

function excerpt(text:string,budget:number){
  if(text.length<=budget&&stringBytes(text)<=budget)return text
  if(budget<stringBytes(omitted))return ''
  // Measure serialized UTF-8 (including escaped characters) and don't split a
  // surrogate pair. Keep both the initial intent and any conclusion at the end.
  let lo=0,hi=Math.min(text.length,budget)+1,best=omitted
  while(lo+1<hi){
    const size=(lo+hi)>>1
    const head=Math.ceil(size/2),tail=size-head
    const candidate=text.slice(0,head).replace(/[\uD800-\uDBFF]$/,'')+omitted+
      (tail?text.slice(-tail).replace(/^[\uDC00-\uDFFF]/,''):'')
    if(stringBytes(candidate)<=budget){lo=size;best=candidate}
    else hi=size
  }
  return best
}

type Message=Thread['messages'][number]
type ReplayTurn={question:Message,answer?:Message,events:Message[]}

function packedTurn({question,answer,events}:ReplayTurn,budget:number){
  const shape={question:'',agent:answer?.from,answer:answer?'':undefined,events:[] as {from:Message['from'],text:string}[]}
  const available=budget-byteLength(JSON.stringify(shape))
  if(available<64)return
  const input=prepareContext(question.text,question.attachments).prompt
  if(input.length+(answer?.text.length??0)+events.reduce((bytes,event)=>bytes+event.text.length,0)<=available){
    const full=JSON.stringify({...shape,question:input,answer:answer?.text,events:events.map(({from,text})=>({from,text}))})
    if(byteLength(full)<=budget)return full
  }
  const inputSize=Math.floor(available*(answer?0.45:0.75))
  shape.question=excerpt(input,events.length||answer?inputSize:available)
  let remaining=available-stringBytes(shape.question)
  if(answer){
    shape.answer=excerpt(answer.text,Math.floor(remaining*(events.length?0.67:1)))
    remaining-=stringBytes(shape.answer)
  }
  // A single large tool output shouldn't push out the other recent steps.
  const selected=events.slice(-8)
  for(let i=selected.length-1;i>=0;i--){
    const event={from:selected[i].from,text:''}
    const share=Math.floor(remaining/(i+1))
    const headerSize=byteLength(JSON.stringify(event))+(shape.events.length?1:0)
    if(share<headerSize+48)continue
    event.text=excerpt(selected[i].text,share-headerSize)
    shape.events.unshift(event)
    remaining-=headerSize+stringBytes(event.text)
  }
  return JSON.stringify(shape)
}

export function continuationPrompt(prompt:string,messages:Thread['messages'],budget=48*1024){
  const replay=conversationHistory(messages,budget)
  return replay?replay+current+prompt:prompt
}

export function conversationHistory(messages:Thread['messages'],budget=48*1024){
  let remaining=Math.floor(budget)-byteLength(replayPrefix+'\n]'+current)
  if(remaining<128)return ''
  const first=messages.findIndex(m=>m.from==='我'&&(!m.trace||m.trace.outcome==='done'))
  if(first<0)return ''
  const rootOf=(index:number)=>{
    let prior=messages[index].retryOf
    while(prior!==undefined&&prior>=0&&prior<index&&messages[prior].from==='我'){
      index=prior;prior=messages[index].retryOf
    }
    return index
  }
  const seen=new Set<number>()
  const completed:ReplayTurn[]=[]
  let goal:ReplayTurn={question:messages[first],events:[]}
  let end=messages.length
  for(let i=messages.length-1;i>=first;i--){
    const question=messages[i]
    if(question.from!=='我')continue
    if(!question.trace||question.trace.outcome==='done'){
      const original=rootOf(i)
      if(!seen.has(original)){
        const events=messages.slice(i+1,end).filter(message=>message.text)
        let answerIndex=events.length-1
        while(answerIndex>=0&&events[answerIndex].from==='系统')answerIndex--
        const [answer]=answerIndex<0?[]:events.splice(answerIndex,1)
        if(answer||question.trace?.outcome==='done'){
          seen.add(original)
          const turn={question,answer,events}
          if(original===first)goal=turn
          else completed.push(turn)
        }
      }
    }
    end=i
  }
  const newest=completed.slice(0,6)
  const older=completed.slice(newest.length)
  const initial=packedTurn(goal,Math.floor(remaining*(newest.length?0.25:1)))
  if(!initial)return ''
  remaining-=byteLength(initial)
  const middleBudget=older.length?Math.floor(remaining/4):0
  const recent:string[]=[]
  const maxRecent=Math.max(256,Math.floor((remaining-middleBudget)/2))
  for(const turn of newest){
    const packed=packedTurn(turn,Math.min(maxRecent,remaining-middleBudget-2))
    if(!packed)break
    recent.unshift(packed)
    remaining-=byteLength(packed)+2
  }
  // Spread small excerpts across the middle rather than retaining only the
  // tail. Within each span favor manual clarifications and recorded outcomes
  // over routine automatic messages.
  const middle:string[]=[]
  const bins=Math.min(4,older.length)
  for(let i=0;i<bins;i++){
    const group=older.slice(Math.floor(i*older.length/bins),Math.floor((i+1)*older.length/bins))
    const turn=group.find(turn=>!turn.question.automatic&&turn.events.some(event=>event.from==='系统'))??
      group.find(turn=>!turn.question.automatic)??group.find(turn=>turn.events.length)??group[0]
    const packed=packedTurn(turn,Math.min(remaining-2,Math.floor(middleBudget/bins)-2))
    if(!packed)continue
    middle.unshift(packed)
    remaining-=byteLength(packed)+2
  }
  return replayPrefix+[initial,...middle,...recent].join(',\n')+'\n]'
}

// Only shrink the recovery copy. Live read_task results and the actual calls stay intact.
export function replayReceipts(messages:unknown[]){
  const raw=JSON.stringify(messages)
  if(byteLength(raw)<=32*1024)return messages
  const fields=raw.match(/"(content|arguments)":"/g)?.length??1
  const share=Math.floor(28*1024/fields)
  return JSON.parse(JSON.stringify(messages,(key,value)=>{
    if(typeof value!=='string')return value
    if(key==='content')return excerpt(value,share)
    if(key==='arguments'&&stringBytes(value)>share)
      return JSON.stringify({已执行参数摘录:excerpt(value,Math.floor(share/2))})
    return value
  })) as unknown[]
}
