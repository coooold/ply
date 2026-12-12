import {diffLines} from 'diff'

export type ChangeSide='old'|'new'
export type ChangeLine={kind:'context'|'add'|'remove',old?:number,new?:number,text:string}
export type ChangeGap={kind:'gap',count:number,old:number,new:number}

export function taskDiff(before:string,after:string){
  const parts=diffLines(before.replaceAll('\r\n','\n'),after.replaceAll('\r\n','\n'),{maxEditLength:1200})
  if(!parts)return

  const rows:(ChangeLine|ChangeGap)[]=[]
  let old=1,newLine=1,added=0,removed=0
  const context=3
  for(const [index,part] of parts.entries()){
    const lines=part.value.replace(/\n$/,'').split('\n')
    if(part.added){
      for(const text of lines)rows.push({kind:'add',new:newLine++,text})
      added+=lines.length
    }else if(part.removed){
      for(const text of lines)rows.push({kind:'remove',old:old++,text})
      removed+=lines.length
    }else{
      const start=index===0?0:context
      const end=index===parts.length-1?0:context
      const hidden=lines.length-start-end
      for(const [position,text] of lines.entries()){
        if(hidden>0&&position===start){
          rows.push({kind:'gap',old,new:newLine,count:hidden})
          old+=hidden
          newLine+=hidden
        }
        if(hidden<=0||position<start||position>=lines.length-end)rows.push({kind:'context',old:old++,new:newLine++,text})
      }
    }
  }
  return {rows,added,removed}
}

export function lineAnchor(line:ChangeLine):{side:ChangeSide,line:number,code:string}{
  return line.new===undefined?{side:'old',line:line.old!,code:line.text}:{side:'new',line:line.new,code:line.text}
}
