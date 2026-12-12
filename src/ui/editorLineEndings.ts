import {Facet,MapMode,StateEffect,StateField,type EditorState} from '@codemirror/state'
import {invertedEffects} from '@codemirror/commands'

const separators=/\r\n|\n|\r/g
const defaultSeparator=Facet.define<string,string>({combine:values=>values[0]??'\n'})
const initialExceptions=Facet.define<ReadonlyMap<number,string>>()
const restoreExceptions=StateEffect.define<ReadonlyMap<number,string>>()
const exceptions=StateField.define<ReadonlyMap<number,string>>({
  create:state=>state.facet(initialExceptions)[0]??new Map(),
  update(previous,transaction){
    for(const effect of transaction.effects)if(effect.is(restoreExceptions))return effect.value
    if(!transaction.docChanged||!previous.size)return previous
    const next=new Map<number,string>()
    for(const [position,separator] of previous){
      const mapped=transaction.changes.mapPos(position,1,MapMode.TrackAfter)
      if(mapped!==null)next.set(mapped,separator)
    }
    return next
  }
})

export function preserveLineEndings(text:string){
  const endings=new Map<number,string>()
  const preferred=text.match(/\r\n|\n|\r/)?.[0]??'\n'
  let removedCharacters=0
  for(const match of text.matchAll(separators)){
    const [separator]=match
    if(separator!==preferred)endings.set(match.index-removedCharacters,separator)
    removedCharacters+=separator.length-1
  }
  return [defaultSeparator.of(preferred),initialExceptions.of(endings),exceptions,
    invertedEffects.of(transaction=>{
      const before=transaction.startState.field(exceptions)
      const after=transaction.state.field(exceptions)
      return before===after?[]:[restoreExceptions.of(before)]
    })]
}

export function sourceText(state:EditorState){
  const preferred=state.facet(defaultSeparator)
  const special=state.field(exceptions)
  return state.doc.toString().replace(/\n/g,(_,position:number)=>special.get(position)??preferred)
}
