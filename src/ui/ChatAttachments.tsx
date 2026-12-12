import {FileCode2,FileText,Image,X} from 'lucide-react'
import {useEffect,useState} from 'react'
import {attachmentLabel,imageTypes,maxImageBytes,maxTextBytes,type ChatAttachment,type ImageAttachment,type ImageType} from '../domain/chatAttachments.ts'
import {invoke} from '../platform/persistence'
import './chat-attachments.css'

const imageExtensions:Record<string,ImageType>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif'}

export async function readAttachment(file:File):Promise<ChatAttachment>{
  const id=crypto.randomUUID()
  const name=file.name||'剪贴板图片'
  const type=imageTypes.find(type=>type===file.type)||imageExtensions[name.split('.').at(-1)!.toLowerCase()]
  if(type){
    if(!file.size||file.size>maxImageBytes)throw Error('图片必须大于 0 字节且不超过 4 MiB。')
    const bytes=new Uint8Array(await file.arrayBuffer())
    const chunks:string[]=[]
    for(let start=0;start<bytes.length;start+=32768)chunks.push(String.fromCharCode(...bytes.subarray(start,start+32768)))
    await invoke('save_chat_image',{id,mediaType:type,data:btoa(chunks.join(''))})
    return {id,kind:'image',name,mediaType:type,size:bytes.length}
  }
  if(file.type.startsWith('image/'))throw Error('请选择 PNG、JPEG、WebP 或 GIF 图片。')
  if(file.size>maxTextBytes)throw Error('文本文件不能超过 24 KiB。')
  let text:string
  try{
    text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
    if(text.includes('\0'))throw Error('二进制文件')
  }catch{throw Error('请选择 UTF-8 文本文件或支持的图片。')}
  return {id,kind:'file',name,text}
}

function Thumbnail({image}:{image:ImageAttachment}){
  const [url,setUrl]=useState('')
  useEffect(()=>{
    let live=true
    void invoke<string>('read_chat_image',{id:image.id}).then(data=>{
      if(live)setUrl('data:'+image.mediaType+';base64,'+data)
    }).catch(()=>{})
    return ()=>{live=false}
  },[image])
  return url?<img src={url} alt="" loading="lazy"/>:<Image aria-hidden="true"/>
}

export function Attachments({items,remove}:{items?:readonly ChatAttachment[],remove?:(id:string)=>void}){
  if(!items?.length)return null
  return <ul className="chat-attachments" aria-label={remove?'待发送的上下文':'消息上下文'}>
    {items.map(item=>{
      const label=attachmentLabel(item)
      const lines=item.kind==='selection'?item.lines:undefined
      const range=lines&&(lines[0]===lines[1]?String(lines[0]):lines.join('–'))
      return <li key={item.id} className="chat-attachment" title={label}>
        {item.kind==='image'?<Thumbnail image={item}/>:item.kind==='selection'?<FileCode2 aria-hidden="true"/>:<FileText aria-hidden="true"/>}
        <span>{item.name}{range&&' · '+range+' 行'}</span>
        {remove&&<button type="button" aria-label={'移除 '+label} title={'移除 '+label} onClick={()=>remove(item.id)}><X aria-hidden="true"/></button>}
      </li>
    })}
  </ul>
}
