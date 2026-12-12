import {javascriptLanguage,jsxLanguage,typescriptLanguage,tsxLanguage} from '@codemirror/lang-javascript'
import {go} from '@codemirror/lang-go'
import {phpLanguage} from '@codemirror/lang-php'
import {pythonLanguage} from '@codemirror/lang-python'
import {rustLanguage} from '@codemirror/lang-rust'
import {lineSymbol} from './symbols.ts'

export type NavigationKind='definition'|'declaration'|'typeDefinition'|'implementation'|'references'

type Tree=ReturnType<typeof typescriptLanguage.parser.parse>
type Node=Tree['topNode']
type Target={path:string,line:number,character:number}
type Identifier={from:number,to:number,name:string}
type SymbolKind='value'|'function'|'class'|'interface'|'type'|'enum'|'import'|'member'
type Symbol={name:string,node:Node,scope:Node,kind:SymbolKind,signature?:boolean,owner?:Symbol}

const start=/^#?[$_\p{ID_Start}]/u
const part=/^[$_\p{ID_Continue}\u200c\u200d]$/u
const lowSurrogate=/[\uDC00-\uDFFF]/

function codePointStart(text:string,offset:number){
  return offset>0&&lowSurrogate.test(text[offset]??'')&&text.charCodeAt(offset-1)>=0xd800&&text.charCodeAt(offset-1)<=0xdbff
    ?offset-1:offset
}

export function identifierAt(text:string,pos:number):Identifier|undefined{
  if(pos<0||pos>text.length)return
  let from=codePointStart(text,pos),to=from
  while(from>0){
    const prev=codePointStart(text,from-1)
    if(!part.test(text.slice(prev,from)))break
    from=prev
  }
  if(text[from-1]==='#')from--
  if(text[to]==='#')to++
  while(to<text.length){
    const char=String.fromCodePoint(text.codePointAt(to)!)
    if(!part.test(char))break
    to+=char.length
  }
  const name=text.slice(from,to)
  if(start.test(name))return {from,to,name}
}

const functions=new Set(['FunctionDeclaration','FunctionExpression','ArrowFunction','MethodDeclaration','MethodType'])
const scopes=new Set(['Script','Block','ClassDeclaration','ClassExpression','InterfaceDeclaration','TypeAliasDeclaration',
  'NamespaceDeclaration','CatchClause','ForStatement','SwitchBody',...functions])
const definitions=new Set(['VariableDefinition','TypeDefinition','PropertyDefinition','PrivatePropertyDefinition'])
const names=new Set([...definitions,'VariableName','TypeName','PropertyName','PrivatePropertyName'])
const foreignParsers={
  go:go().language.parser,php:phpLanguage.parser,phtml:phpLanguage.parser,
  py:pythonLanguage.parser,pyi:pythonLanguage.parser,rs:rustLanguage.parser
}

function parser(path:string){
  switch(path.toLowerCase().split('.').pop()){
    case 'js':case 'mjs':case 'cjs':return javascriptLanguage.parser
    case 'jsx':return jsxLanguage.parser
    case 'ts':case 'mts':case 'cts':return typescriptLanguage.parser
    case 'tsx':return tsxLanguage.parser
  }
}

function ancestor(node:Node|null,predicate:(node:Node)=>boolean):Node|null{
  for(let current=node;current;current=current.parent)if(predicate(current))return current
  return null
}

const isFunction=(node:Node)=>functions.has(node.name)||(node.name==='Property'&&!!node.getChild('ParamList'))
const containingScope=(node:Node|null)=>ancestor(node,node=>scopes.has(node.name)||isFunction(node))!
const pathScope=(node:Node,scope:Node)=>node.from>=scope.from&&node.to<=scope.to
const isOwner=(symbol:Symbol)=>symbol.kind==='class'||symbol.kind==='interface'
const hasType=(symbol:Symbol)=>isOwner(symbol)||symbol.kind==='type'||symbol.kind==='enum'||symbol.kind==='import'
const isStatic=(node:Node)=>!!node.parent?.getChild('static')

function index(text:string,tree:Tree){
  const nameOf=(node:Node)=>text.slice(node.from,node.to)
  const declarations=new Map<number,Symbol>()
  const lexical=new Map<string,Symbol[]>()
  const owners=new Map<number,Symbol>()
  const members=new Map<Symbol,Symbol[]>()
  const references:Node[]=[]

  tree.iterate({enter(cursor){
    if(!names.has(cursor.name))return
    const node=cursor.node,parent=node.parent
    if(!parent)return
    if(!definitions.has(node.name)){
      references.push(node)
      return
    }
    const name=nameOf(node)
    let kind:SymbolKind=node.name==='TypeDefinition'?'type':'value'
    let scope=containingScope(parent)
    let signature=false
    let owner:Symbol|undefined
    switch(parent.name){
      case 'ClassDeclaration':case 'ClassExpression':
        kind='class'
        if(parent.name==='ClassDeclaration')scope=containingScope(parent.parent)
        signature=!!parent.getChild('abstract')
        break
      case 'InterfaceDeclaration':
        kind='interface'
        scope=containingScope(parent.parent)
        signature=true
        break
      case 'EnumDeclaration':
        kind='enum'
        break
      case 'TypeAliasDeclaration':case 'NamespaceDeclaration':
        scope=containingScope(parent.parent)
        break
      case 'FunctionDeclaration':case 'FunctionExpression':
        kind='function'
        if(parent.name==='FunctionDeclaration')scope=containingScope(parent.parent)
        signature=!parent.getChild('Block')
        break
      case 'ImportGroup':case 'ImportDeclaration':
        kind='import'
        break
      case 'MethodType':case 'PropertyType':case 'MethodDeclaration':case 'PropertyDeclaration':
        if(node.name==='PropertyDefinition'||node.name==='PrivatePropertyDefinition'){
          const body=parent.parent
          owner=body&&(body.name==='ClassBody'||body.name==='ObjectType')&&body.parent
            ?owners.get(body.parent.from):undefined
          if(!owner)return
          kind='member'
          signature=owner.kind==='interface'||!!parent.getChild('abstract')||
            (parent.name==='MethodDeclaration'&&!parent.getChild('Block'))
        }
        break
      case 'Property':
        if(node.nextSibling===null)references.push(node)
        return
    }
    if(kind==='value'){
      const statement=ancestor(parent,current=>isFunction(current)||current.name==='VariableDeclaration')
      if(statement?.getChild('var')){
        scope=ancestor(statement.parent,current=>isFunction(current)||current.name==='Script')??scope
      }
    }
    if(!start.test(name))return
    const symbol={name,node,scope,kind,signature,owner}
    declarations.set(node.from,symbol)
    if(isOwner(symbol))owners.set(parent.from,symbol)
    if(owner){
      const entries=members.get(owner)
      if(entries)entries.push(symbol)
      else members.set(owner,[symbol])
    }else{
      const entries=lexical.get(name)
      if(entries)entries.push(symbol)
      else lexical.set(name,[symbol])
    }
  }})

  function lookup(node:Node,type:boolean){
    const candidates=(lexical.get(nameOf(node))??[]).filter(symbol=>pathScope(node,symbol.scope)&&
      (type?hasType(symbol):symbol.kind!=='type'&&symbol.kind!=='interface'))
    return candidates.sort((a,b)=>(a.scope.to-a.scope.from)-(b.scope.to-b.scope.from)||Number(!!a.signature)-Number(!!b.signature))[0]
  }

  const hierarchy=new Map<Symbol,Symbol[]>()
  for(const owner of owners.values()){
    const parents:Symbol[]=[]
    let inherited=false
    for(let node=owner.node.nextSibling;node;node=node.nextSibling){
      if(node.name==='extends'||node.name==='implements')inherited=true
      if(!inherited)continue
      const parent=node.name==='ParameterizedType'?node.firstChild:node
      if(parent&&(parent.name==='VariableName'||parent.name==='TypeName')){
        const resolved=lookup(parent,true)
        if(resolved&&isOwner(resolved))parents.push(resolved)
      }
    }
    hierarchy.set(owner,parents)
  }

  function lineage(owner:Symbol){
    const family=new Set<Symbol>([owner])
    for(const symbol of family)for(const parent of hierarchy.get(symbol)??[])family.add(parent)
    return [...family]
  }

  function findMember(owner:Symbol,name:string,staticMember:boolean){
    for(const type of lineage(owner)){
      if(type.kind==='interface'&&owner.kind==='class')continue
      const matches=ownMembers(type,name,staticMember)
      if(matches.length)return matches.find(member=>!member.signature)??matches[0]
    }
  }

  function ownMembers(owner:Symbol,name:string,staticMember:boolean){
    return (members.get(owner)??[]).filter(member=>member.name===name&&isStatic(member.node)===staticMember)
  }

  function declaredType(symbol:Symbol,seen:Set<number>):Symbol|undefined{
    if(hasType(symbol))return symbol
    const parent=symbol.node.parent!
    const annotation=symbol.kind==='value'
      ?sibling(symbol.node,'TypeAnnotation')
      :parent.getChild('TypeAnnotation')
    if(annotation){
      const type=annotation.getChild('TypeName')??annotation.getChild('ParameterizedType')?.getChild('TypeName')
      return type?lookup(type,true):undefined
    }
    const initializer=sibling(symbol.node,'Equals')?.nextSibling
    if(initializer)return expressionType(initializer,seen)
  }

  function expressionType(node:Node,seen:Set<number>):Symbol|undefined{
    if(node.name==='NewExpression'){
      const name=node.getChild('VariableName')
      return name?lookup(name,true):undefined
    }
    if(node.name==='ParenthesizedExpression'&&node.firstChild?.nextSibling)
      return expressionType(node.firstChild.nextSibling,seen)
    const expression=node.name==='CallExpression'?node.firstChild:node
    const token=expression?.name==='MemberExpression'?expression.lastChild:expression
    if(token){
      const symbol=resolve(token,seen)
      if(symbol)return declaredType(symbol,seen)
    }
  }

  function resolve(node:Node,seen=new Set<number>()):Symbol|undefined{
    if(seen.has(node.from))return
    seen.add(node.from)
    const definition=declarations.get(node.from)
    if(definition)return definition
    if(node.name==='PropertyDefinition'&&(node.parent?.name!=='Property'||node.nextSibling))return
    if(node.name==='VariableName'||node.name==='TypeName'||node.name==='PropertyDefinition'){
      if(node.parent?.name==='ImportGroup')return
      return lookup(node,node.name==='TypeName'||node.prevSibling?.name==='extends')
    }
    const receiver=node.parent?.name==='MemberExpression'?node.parent.firstChild:null
    if(!receiver||receiver.from===node.from)return
    const staticReference=receiver.name==='VariableName'&&lookup(receiver,false)?.kind==='class'
    const memberName=nameOf(node)
    if(receiver.name==='this'||receiver.name==='super'){
      const containing=ancestor(receiver,current=>owners.has(current.from))
      const owner=containing&&owners.get(containing.from)
      if(!owner)return
      const method=ancestor(receiver,current=>current.name==='MethodDeclaration'||current.name==='PropertyDeclaration')
      const staticMember=!!method?.getChild('static')
      if(receiver.name==='this')return findMember(owner,memberName,staticMember)
      const base=hierarchy.get(owner)?.find(symbol=>symbol.kind==='class')
      if(base)return findMember(base,memberName,staticMember)
      return
    }
    const type=expressionType(receiver,seen)
    if(type&&isOwner(type))return findMember(type,memberName,staticReference)
  }

  function abstractions(symbol:Symbol){
    const owner=symbol.owner??symbol
    if(!isOwner(owner))return []
    const parents=lineage(owner).slice(1)
    if(!symbol.owner)return parents.filter(parent=>parent.signature)
    return parents.flatMap(parent=>ownMembers(parent,symbol.name,isStatic(symbol.node))).filter(member=>member.signature)
  }

  function implementations(symbol:Symbol){
    const owner=symbol.owner??symbol
    if(!isOwner(owner))return symbol.signature?[]:[symbol]
    const derived=[...owners.values()].filter(candidate=>lineage(candidate).includes(owner))
    if(!symbol.owner)return derived.filter(candidate=>!candidate.signature)
    return derived.flatMap(candidate=>{
      if(candidate.kind==='interface')return []
      const members=ownMembers(candidate,symbol.name,isStatic(symbol.node)).filter(member=>!member.signature)
      if(members.length||candidate.signature)return members
      const inherited=findMember(candidate,symbol.name,isStatic(symbol.node))
      return inherited&&!inherited.signature?[inherited]:[]
    })
  }

  return (token:Identifier,kind:NavigationKind)=>{
    const node=tree.resolveInner(token.from,1)
    if(node.from!==token.from||node.to!==token.to||!names.has(node.name))return []
    const symbol=resolve(node)
    if(!symbol)return []
    switch(kind){
      case 'definition': {
        if(symbol.kind==='function')return [lookup(node,false)??symbol]
        if(symbol.owner&&symbol.signature&&symbol.owner.kind==='class')
          return [findMember(symbol.owner,symbol.name,isStatic(symbol.node))??symbol]
        return [symbol]
      }
      case 'declaration': {
        if(symbol.signature)return [symbol]
        const overload=symbol.kind==='function'?lexical.get(symbol.name)?.find(entry=>entry.signature&&
          entry.scope.from===symbol.scope.from&&entry.scope.to===symbol.scope.to):undefined
        const related=abstractions(symbol)
        return overload?[overload]:related.length?related:[symbol]
      }
      case 'typeDefinition': {
        const type=declaredType(symbol,new Set([node.from]))
        return type?[type]:[]
      }
      case 'implementation':return implementations(symbol)
      case 'references': {
        const family=new Set([symbol,...abstractions(symbol),...implementations(symbol)])
        return references.filter(reference=>reference.from!==node.from&&
          (nameOf(reference)===symbol.name)&&family.has(resolve(reference)!)).map(reference=>({node:reference}))
      }
    }
  }
}

function sibling(node:Node,name:string){
  for(let current=node.nextSibling;current;current=current.nextSibling){
    if(current.name===name)return current
    if(['Equals',',',';',')','Arrow'].includes(current.name))break
  }
  return undefined
}

function localDefinition(text:string,path:string,token:Identifier):Target[]{
  const extension=path.toLowerCase().split('.').pop()??''
  const parser=foreignParsers[extension as keyof typeof foreignParsers]
  const tree=parser?.parse(text)
  const valid=(from:number,to:number)=>{
    if(!tree)return true
    const node=tree.resolveInner(from,1)
    return node.from===from&&node.to===to&&!/Comment|String/.test(node.name)
  }
  if(!valid(token.from,token.to))return []
  let from=0,line=0
  const targets:Target[]=[]
  for(const row of text.split('\n')){
    const symbol=lineSymbol(row)
    if(symbol?.name===token.name&&valid(from+symbol.character,from+symbol.character+token.name.length))
      targets.push({path,line,character:symbol.character})
    from+=row.length+1
    line++
  }
  return targets.length===1?targets:[]
}

let cached:{text:string,path:string,find:ReturnType<typeof index>}|undefined
export function localTargets(text:string,path:string,pos:number,kind:NavigationKind):Target[]{
  const token=identifierAt(text,pos)
  if(!token)return []
  const syntax=parser(path)
  if(!syntax)return kind==='definition'||kind==='declaration'?localDefinition(text,path,token):[]
  if(cached?.text!==text||cached.path!==path)cached={text,path,find:index(text,syntax.parse(text))}
  const offsets=[...new Set(cached.find(token,kind).map(({node})=>node.from))].sort((a,b)=>a-b)
  let line=0,lineStart=0,newline=text.indexOf('\n')
  return offsets.map(from=>{
    while(newline!==-1&&newline<from){
      line++
      lineStart=newline+1
      newline=text.indexOf('\n',lineStart)
    }
    return {path,line,character:from-lineStart}
  })
}
