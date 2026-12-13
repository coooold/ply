import {basePack} from '../i18n/registry.ts'

export const imageTypes=['image/png','image/jpeg','image/webp','image/gif'] as const
export type ImageType=(typeof imageTypes)[number]
type Attachment={id:string,name:string}
export const clipboardImageName='剪贴板图片'
export type ImageAttachment=Attachment & {kind:'image',mediaType:ImageType,size:number,unnamed?:boolean}
export function isUnnamedImage(image:ImageAttachment){
  // Legacy snapshots stored the same name for unnamed images and files with that name.
  return image.unnamed===true
}
export type TextAttachment=Attachment & {
  kind:'file'|'selection',text:string,path?:string,project?:string,lines?:[number,number]
}
export type ChatAttachment=TextAttachment|ImageAttachment

export function attachmentDisplayName(attachment:ChatAttachment,clipboardLabel:()=>string){
  return attachment.kind==='image'&&isUnnamedImage(attachment)?clipboardLabel():attachment.name
}

export const maxTextBytes=24*1024
export const maxImageBytes=4*1024*1024
const maxImagesBytes=6*1024*1024
const textBytes=(text:string)=>new TextEncoder().encode(text).length

export function attachmentRange([first,last]:[number,number]){
  return first===last?String(first):first+'–'+last
}

export function attachmentLabel(attachment:ChatAttachment,
  describeRange=(location:string,lines:string)=>location+' · '+lines+' 行'){
  if(attachment.kind==='image')return attachment.name
  const {project,path,name,lines}=attachment
  const location=[project,path??name].filter(Boolean).join(' / ')
  return lines?describeRange(location,attachmentRange(lines)):location
}

export function attachmentIssue(attachments:readonly ChatAttachment[]){
  let text=0,images=0,count=0
  for(const attachment of attachments){
    if(attachment.kind==='image'){
      if(attachment.size>maxImageBytes)return 'chat.attachmentSingleImageLimit'
      images+=attachment.size
      count++
    }else text+=textBytes(attachmentLabel(attachment))+textBytes(attachment.text)
  }
  if(text>maxTextBytes)return 'chat.attachmentTotalTextLimit'
  if(images>maxImagesBytes)return 'chat.attachmentTotalImageLimit'
  if(count>12)return 'chat.attachmentImageCountLimit'
}

export function attachmentError(attachments:readonly ChatAttachment[]){
  const issue=attachmentIssue(attachments)
  if(issue)return basePack.messages[issue]
}

export function prepareContext(prompt:string,attachments:readonly ChatAttachment[]=[]){
  const images:ImageAttachment[]=[]
  const text=attachments.map(attachment=>{
    if(attachment.kind==='image'){
      images.push(attachment)
      return {type:'图片',name:attachment.name}
    }
    return {
      type:attachment.kind==='file'?'文件':'代码选区',
      file:attachmentLabel(attachment),
      content:attachment.text
    }
  })
  return {
    prompt:text.length?[
      prompt||'请查看附加的上下文。',
      (images.length?'附加上下文（图片按列出的顺序提供）':'附加上下文')+'\n'+JSON.stringify(text)
    ].join('\n\n'):prompt,
    images
  }
}
