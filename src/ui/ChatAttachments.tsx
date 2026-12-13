import {FileCode2,FileText,Image} from 'lucide-react'
import {useEffect,useState} from 'react'
import {attachmentDisplayName,attachmentLabel,attachmentRange,clipboardImageName,imageTypes,maxImageBytes,maxTextBytes,type ChatAttachment,type ImageAttachment,type ImageType} from '../domain/chatAttachments.ts'
import {useI18n,type I18n} from '../i18n/index.ts'
import {invoke} from '../platform/persistence'
import './chat-attachments.css'

const imageExtensions:Record<string,ImageType>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif'}

export async function readAttachment(file:File,t:I18n['t']):Promise<ChatAttachment>{
  const id=crypto.randomUUID()
  const name=file.name||clipboardImageName
  const type=imageTypes.find(type=>type===file.type)||imageExtensions[name.split('.').at(-1)!.toLowerCase()]
  if(type){
    if(!file.size||file.size>maxImageBytes)throw Error(t('chat.attachmentImageSize'))
    const bytes=new Uint8Array(await file.arrayBuffer())
    const chunks:string[]=[]
    for(let start=0;start<bytes.length;start+=32768)chunks.push(String.fromCharCode(...bytes.subarray(start,start+32768)))
    await invoke('save_chat_image',{id,mediaType:type,data:btoa(chunks.join(''))})
    return {id,kind:'image',name,mediaType:type,size:bytes.length,unnamed:!file.name}
  }
  if(file.type.startsWith('image/'))throw Error(t('chat.attachmentImageType'))
  if(file.size>maxTextBytes)throw Error(t('chat.attachmentTextSize'))
  let text:string
  try{
    text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
    if(text.includes('\0'))throw Error('二进制文件')
  }catch{throw Error(t('chat.attachmentTextType'))}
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
  const {t}=useI18n()
  if(!items?.length)return null
  const describeRange=(location:string,lines:string)=>t('chat.attachmentLines',{location,lines})
  return <ul className="chat-attachments" aria-label={t(remove?'chat.pendingAttachments':'chat.messageAttachments')}>
    {items.map(item=>{
      const lines=item.kind==='selection'?item.lines:undefined
      const name=lines?describeRange(item.name,attachmentRange(lines)):attachmentDisplayName(item,()=>t('chat.clipboardImage'))
      const label=item.kind==='image'?name:attachmentLabel(item,describeRange)
      const hint=remove?t('chat.removeAttachment',{label}):undefined
      return <li key={item.id} className="chat-attachment" title={hint??label} tabIndex={remove?0:undefined}
        aria-label={hint} aria-keyshortcuts={remove?'Delete':undefined} onKeyDown={remove?event=>{
          if(event.key!=='Delete'||event.nativeEvent.isComposing||event.keyCode===229)return
          event.preventDefault()
          if(!event.repeat)remove(item.id)
        }:undefined}>
        {item.kind==='image'?<Thumbnail image={item}/>:item.kind==='selection'?<FileCode2 aria-hidden="true"/>:<FileText aria-hidden="true"/>}
        <span>{name}</span>
      </li>
    })}
  </ul>
}
