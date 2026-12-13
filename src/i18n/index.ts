import {createContext,createElement,useContext,useMemo,type ReactNode} from 'react'
import {createI18n} from './messages.ts'
import {basePack} from './registry.ts'

export * from './registry.ts'
export * from './messages.ts'

export type I18n = ReturnType<typeof createI18n>
const I18nContext=createContext(createI18n(basePack.locale))

export function I18nProvider({locale=basePack.locale,children}:{locale?:string,children:ReactNode}) {
  const value=useMemo(()=>createI18n(locale),[locale])
  return createElement(I18nContext.Provider,{value},children)
}

export function useI18n() {
  return useContext(I18nContext)
}
