export const imageTypes=['image/png','image/jpeg','image/webp','image/gif'] as const
export type ImageType=(typeof imageTypes)[number]
type Attachment={id:string,name:string}
export type ImageAttachment=Attachment & {kind:'image',mediaType:ImageType,size:number}
export type TextAttachment=Attachment & {
  kind:'file'|'selection',text:string,path?:string,project?:string,lines?:[number,number]
}
export type ChatAttachment=TextAttachment|ImageAttachment

export const maxTextBytes=24*1024
export const maxImageBytes=4*1024*1024
const maxImagesBytes=6*1024*1024
const textBytes=(text:string)=>new TextEncoder().encode(text).length

export function attachmentLabel(attachment:ChatAttachment){
  if(attachment.kind==='image')return attachment.name
  const {project,path,name,lines}=attachment
  const location=[project,path??name].filter(Boolean).join(' / ')
  return lines?location+' · '+lines[0]+(lines[0]===lines[1]?'':'–'+lines[1])+' 行':location
}

export function attachmentError(attachments:readonly ChatAttachment[]){
  let text=0,images=0,count=0
  for(const attachment of attachments){
    if(attachment.kind==='image'){
      if(attachment.size>maxImageBytes)return '单张图片不能超过 4 MiB。'
      images+=attachment.size
      count++
    }else text+=textBytes(attachmentLabel(attachment))+textBytes(attachment.text)
  }
  if(text>maxTextBytes)return '每条消息的文件和选区总计不能超过 24 KiB，请添加较小的文件或选区。'
  if(images>maxImagesBytes)return '每条消息的图片总计不能超过 6 MiB。'
  if(count>12)return '每条消息最多添加 12 张图片。'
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
