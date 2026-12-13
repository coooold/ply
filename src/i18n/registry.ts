import zhCommon from './locales/zh-CN/common.json' with {type:'json'}
import zhSettings from './locales/zh-CN/settings.json' with {type:'json'}
import zhChat from './locales/zh-CN/chat.json' with {type:'json'}
import enCommon from './locales/en-US/common.json' with {type:'json'}
import enSettings from './locales/en-US/settings.json' with {type:'json'}
import enChat from './locales/en-US/chat.json' with {type:'json'}

export type Message = string | {other:string} & Partial<Record<Intl.LDMLPluralRule,string>>
export interface LanguagePack {
  locale:string
  name:string
  messages:Record<string,Message>
}

export const basePack = {
  locale:'zh-CN', name:'简体中文', messages:{...zhCommon,...zhSettings,...zhChat}
} as const satisfies LanguagePack

export const languagePacks = [
  basePack,
  {locale:'en-US', name:'English', messages:{...enCommon,...enSettings,...enChat}}
] as const satisfies readonly LanguagePack[]

export type MessageKey = keyof typeof basePack.messages
export type Locale = typeof languagePacks[number]['locale']

export function resolveLocale(value:unknown):Locale {
  return languagePacks.find(pack=>pack.locale===value)?.locale ?? basePack.locale
}
