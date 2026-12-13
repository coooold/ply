import {basePack,languagePacks,type LanguagePack,type MessageKey} from './registry.ts'

const placeholder = /\{([a-zA-Z_]\w*)\}/g
function variables(text:string) {
  return [...new Set(Array.from(text.matchAll(placeholder),match=>match[1]))].sort().join(',')
}

function templateError(key:string,text:string,reference:string) {
  if (!text.trim() || text.trim()===key) return 'empty translation or raw key'
  if (!text.includes('{') && !reference.includes('{')) return
  const expected=variables(reference)
  const actual=variables(text)
  if (actual!==expected) return 'expected variables {'+expected+'}, got {'+actual+'}'
}

export function validateLanguagePacks(packs:readonly LanguagePack[]=languagePacks) {
  const errors:string[]=[]
  for (const {locale,messages} of packs) {
    for (const [key,reference] of Object.entries(basePack.messages)) {
      const message=messages[key]
      if (!message) {
        errors.push(locale+' '+key+' missing translation')
        continue
      }
      const forms=typeof message==='string'?{other:message}:message
      if (!forms.other) errors.push(locale+' '+key+' missing other')
      for (const [form,text] of Object.entries(forms)) {
        const error=templateError(key,text,reference)
        if (error) errors.push(locale+' '+key+' ['+form+'] '+error)
      }
    }
    for (const key of Object.keys(messages)) {
      if (!Object.hasOwn(basePack.messages,key)) errors.push(locale+' '+key+' unexpected key')
    }
  }
  return errors
}

export type MessageParams = Record<string,string|number>

export function createI18n(value:unknown, packs:readonly LanguagePack[]=languagePacks) {
  const {locale,messages}=packs.find(pack=>pack.locale===value) ?? basePack
  const plurals=new Intl.PluralRules(locale)
  const numbers=new Intl.NumberFormat(locale)
  const dates=new Intl.DateTimeFormat(locale)

  function formatNumber(value:number,options?:Intl.NumberFormatOptions) {
    return (options?new Intl.NumberFormat(locale,options):numbers).format(value)
  }
  function formatDate(value:Date|number,options?:Intl.DateTimeFormatOptions) {
    return (options?new Intl.DateTimeFormat(locale,options):dates).format(value)
  }
  function t(key:MessageKey,params:MessageParams={}) {
    const reference=basePack.messages[key]
    const message=messages[key]
    const text=typeof message==='string'?message:
      message?.[plurals.select(Number(params.count))] ?? message?.other
    const template=!text || templateError(key,text,reference)?reference:text
    if (!template.includes('{')) return template
    return template.replace(placeholder,(_,name:string)=>{
      const value=params[name]
      return typeof value==='number'?formatNumber(value):value ?? '—'
    })
  }
  return {locale,t,formatDate,formatNumber}
}

const defaultTranslation=createI18n(basePack.locale).t

export class LocalizedError extends Error {
  readonly key:MessageKey
  readonly params?:MessageParams

  constructor(key:MessageKey,params?:MessageParams){
    super(defaultTranslation(key,params))
    this.key=key
    this.params=params
  }
}

export function errorText(error:unknown,translate:ReturnType<typeof createI18n>['t']){
  return error instanceof LocalizedError?translate(error.key,error.params):
    error instanceof Error?error.message:String(error)
}
