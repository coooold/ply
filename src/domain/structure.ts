import {goLanguage} from '@codemirror/lang-go'
import {javascriptLanguage,jsxLanguage,typescriptLanguage,tsxLanguage} from '@codemirror/lang-javascript'
import {phpLanguage} from '@codemirror/lang-php'
import {pythonLanguage} from '@codemirror/lang-python'
import {rustLanguage} from '@codemirror/lang-rust'
import {lineSymbol} from './symbols.ts'

export type StructureSymbol={name:string,kind:string,container?:string,line:number,character:number}

type Parser=typeof typescriptLanguage.parser
type Node=ReturnType<Parser['parse']>['topNode']
type Scope={name:string,kind:string,container?:string,to:number}
type Entry=Omit<StructureSymbol,'line'|'character'>&{offset:number}
type Add=(name:string,kind:string,offset:number,container?:string)=>void
type Context={
  text:string
  owner?:Scope
  prefix?:string
  declare:(name:Node|null,kind:string,container?:string)=>void
  enter:(node:Node,name:string,kind:string,container?:string)=>void
  qualified?:(node:Node)=>void
}

const namePattern=/^#?[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u
const qualify=(container:string|undefined,name:string)=>container?container+'.'+name:name
const fullName=(scope:Scope|undefined)=>scope&&(scope.name?qualify(scope.container,scope.name):scope.container)
const nodeText=(text:string,node:Node)=>text.slice(node.from,node.to)

function child(node:Node,...names:string[]){
  for(let current=node.firstChild;current;current=current.nextSibling){
    if(names.includes(current.name))return current
  }
  return null
}

const jsDeclarations:Record<string,string>={
  ClassDeclaration:'类', InterfaceDeclaration:'接口', EnumDeclaration:'枚举',
  TypeAliasDeclaration:'类型', FunctionDeclaration:'函数', AmbientFunctionDeclaration:'函数'
}
const classMembers:Record<string,string>={
  MethodDeclaration:'方法', MethodType:'方法', PropertyDeclaration:'字段', PropertyType:'字段'
}
const callableJs=new Set(['ArrowFunction','FunctionExpression'])
const namedJsBodies:Record<string,string>={ObjectExpression:'对象', ClassExpression:'类'}

function jsVariableInitializer(name:Node){
  const next=name.nextSibling
  const equals=next?.name==='TypeAnnotation'?next.nextSibling:next
  return equals?.name==='Equals'?equals.nextSibling:null
}

function jsBinding(node:Node,name:Node|null,value:Node|null,kind:string,context:Context){
  if(!name)return
  const valueKind=value&&namedJsBodies[value.name]
  const symbolKind=valueKind??(value&&callableJs.has(value.name)?(kind==='字段'?'方法':'函数'):kind)
  context.declare(name,symbolKind)
  if(value&&(valueKind||callableJs.has(value.name)))
    context.enter(value,nodeText(context.text,name).replace(/^['"]|['"]$/g,''),symbolKind)
  else if(kind==='方法')context.enter(node,nodeText(context.text,name),'方法')
}

function jsStructure(node:Node,context:Context){
  const {declare,enter,text,owner}=context
  const kind=jsDeclarations[node.name]
  if(kind){
    const name=child(node,'TypeDefinition','VariableDefinition')
    if(name){
      declare(name,kind)
      enter(node,nodeText(text,name),kind)
    }
    return
  }
  switch(node.name){
    case 'NamespaceDeclaration': {
      const parts=[...node.getChildren('VariableDefinition'),...node.getChildren('PropertyDefinition')]
      let container=fullName(owner)
      for(const [index,part] of parts.entries()){
        const name=nodeText(text,part)
        declare(part,'命名空间',container)
        if(index===parts.length-1)enter(node,name,'命名空间',container)
        container=qualify(container,name)
      }
      break
    }
    case 'VariableDeclaration': {
      if(node.parent?.name!=='Script'&&node.parent?.name!=='ExportDeclaration'&&
        node.parent?.name!=='AmbientDeclaration'&&node.parent?.parent?.name!=='NamespaceDeclaration')return
      const kind=node.getChild('const')?'常量':'变量'
      for(let binding=node.firstChild;binding;binding=binding.nextSibling){
        if(binding.name==='VariableDefinition')jsBinding(node,binding,jsVariableInitializer(binding),kind,context)
        if(binding.name==='ObjectPattern'||binding.name==='ArrayPattern'){
          const pending=[binding]
          while(pending.length){
            const next=pending.pop()!
            if(next.name==='VariableDefinition')declare(next,kind)
            if(['ObjectPattern','ArrayPattern','PatternProperty','AssignmentPattern'].includes(next.name)){
              for(let child=next.lastChild;child;child=child.prevSibling)pending.push(child)
            }
          }
        }
      }
      break
    }
    case 'MethodDeclaration':case 'PropertyDeclaration':case 'MethodType':case 'PropertyType': {
      if(!owner||!['ClassBody','ObjectType'].includes(node.parent?.name??''))return
      if(node.parent?.parent?.to!==owner.to)return
      const name=child(node,'PropertyDefinition','PrivatePropertyDefinition','String','Number')
      jsBinding(node,name,name&&jsVariableInitializer(name),classMembers[node.name],context)
      break
    }
    case 'Property': {
      if(owner?.kind!=='对象'||node.parent?.to!==owner.to)return
      const name=child(node,'PropertyDefinition','String','Number')
      const next=name?.nextSibling
      if(next?.name===':')jsBinding(node,name,next.nextSibling,'字段',context)
      else if(node.getChild('ParamList'))jsBinding(node,name,null,'方法',context)
      break
    }
    case 'PropertyName':
      if(node.parent?.name==='EnumBody')declare(node,'枚举成员')
      break
    case 'VariableDefinition': {
      if(owner?.kind!=='方法'||owner.name!=='constructor'||node.parent?.name!=='ParamList')return
      let prev=node.prevSibling
      while(prev?.name==='readonly'||prev?.name==='override')prev=prev.prevSibling
      if(prev?.name==='Privacy'||node.prevSibling?.name==='readonly')declare(node,'字段',owner.container)
      break
    }
  }
}

function pythonStructure(node:Node,context:Context){
  const {declare,enter,owner,text}=context
  if(node.name==='ClassDefinition'||node.name==='FunctionDefinition'){
    const name=node.getChild('VariableName')
    if(!name)return
    const kind=node.name==='ClassDefinition'?'类':owner?.kind==='类'?'方法':'函数'
    declare(name,kind)
    enter(node,nodeText(text,name),kind)
  }
  if(node.name!=='AssignStatement')return
  const module=node.parent?.name==='Script'
  const classField=owner?.kind==='类'&&node.parent?.parent?.name==='ClassDefinition'
  const instanceField=owner?.kind==='方法'
  if(!module&&!classField&&!instanceField)return
  const tokens:Node[]=[]
  let previous=0
  for(let token=node.firstChild;token;token=token.nextSibling){
    if(token.name==='AssignOp'){
      if(nodeText(text,token)!=='=')return
      previous=tokens.length
    }else if(token.name!=='TypeDef')tokens.push(token)
  }
  const targets=node.getChild('AssignOp')?tokens.slice(0,previous):tokens
  const kind=classField||instanceField?'字段':node.getChild('LambdaExpression')?'函数':'变量'
  function bind(target:Node){
    if(!instanceField&&target.name==='VariableName')declare(target,kind)
    if(instanceField&&target.name==='MemberExpression'&&target.firstChild?.name==='VariableName'&&
      nodeText(text,target.firstChild)==='self')declare(target.getChild('PropertyName'),kind,owner.container)
    if(['TupleExpression','ArrayExpression','ParenthesizedExpression'].includes(target.name)){
      for(let item=target.firstChild;item;item=item.nextSibling)bind(item)
    }
  }
  for(const target of targets)bind(target)
}

const rustDeclarations:Record<string,[string,string]>={
  ModItem:['模块','BoundIdentifier'], StructItem:['结构体','TypeIdentifier'], UnionItem:['联合体','TypeIdentifier'],
  EnumItem:['枚举','TypeIdentifier'], TraitItem:['特征','TypeIdentifier'], ConstItem:['常量','BoundIdentifier'],
  StaticItem:['变量','BoundIdentifier'], TypeItem:['类型','TypeIdentifier'], AssociatedType:['类型','TypeIdentifier'],
  MacroDefinition:['宏','Identifier'], EnumVariant:['枚举成员','Identifier'], FieldDeclaration:['字段','FieldIdentifier']
}
const rustContainers=new Set(['ModItem','StructItem','UnionItem','EnumItem','TraitItem','EnumVariant','FunctionItem'])

function rustType(node:Node|null,text:string):string|undefined{
  if(!node)return
  if(node.name==='TypeIdentifier'||node.name==='ScopedTypeIdentifier')
    return nodeText(text,node).split(/\s*::\s*/).filter(Boolean).join('.')
  if(node.name==='GenericType'||node.name==='ReferenceType'){
    return rustType(child(node,'TypeIdentifier','ScopedTypeIdentifier','GenericType','ReferenceType'),text)
  }
}

function rustStructure(node:Node,context:Context){
  const {declare,enter,owner,text}=context
  if(node.name==='ImplItem'){
    const type=node.getChild('for')?.nextSibling??
      child(node,'TypeIdentifier','ScopedTypeIdentifier','GenericType','ReferenceType')
    const target=rustType(type,text)
    if(target){
      const parts=target.split('.')
      const container=(fullName(owner)??'').split('.').filter(Boolean)
      if(parts[0]==='crate'){container.length=0;parts.shift()}
      if(parts[0]==='self')parts.shift()
      while(parts[0]==='super'){container.pop();parts.shift()}
      const name=parts.pop()
      if(name)enter(node,name,'实现',container.concat(parts).join('.'))
    }
    return
  }
  const rule=node.name==='FunctionItem'
    ?[owner?.kind==='实现'||owner?.kind==='特征'?'方法':'函数','BoundIdentifier']
    :rustDeclarations[node.name]
  if(!rule)return
  const [kind,definition]=rule
  const name=node.getChild(definition)
  if(!name)return
  declare(name,kind)
  if(rustContainers.has(node.name))enter(node,nodeText(text,name),kind)
}

function goType(node:Node|null):Node|null{
  if(!node||node.name==='TypeName')return node
  if(node.name==='QualifiedType')return node.getChild('TypeName')
  if(node.name==='ParameterizedType'||node.name==='PointerType'||node.name==='Parameter')
    return goType(child(node,'TypeName','QualifiedType','ParameterizedType','PointerType'))
  return null
}

function goStructure(node:Node,context:Context){
  const {declare,enter,text,prefix}=context
  switch(node.name){
    case 'PackageClause':
      declare(node.getChild('DefName'),'包')
      context.qualified?.(node)
      break
    case 'TypeSpec': {
      const name=node.getChild('DefName')
      if(!name)return
      const kind=node.getChild('StructType')?'结构体':node.getChild('InterfaceType')?'接口':'类型'
      declare(name,kind)
      enter(node,nodeText(text,name),kind)
      break
    }
    case 'FunctionDecl':
      declare(node.getChild('DefName'),'函数')
      break
    case 'MethodDecl': {
      const receiver=goType(node.getChild('Parameters')?.getChild('Parameter')??null)
      declare(node.getChild('FieldName'),'方法',receiver?qualify(prefix,nodeText(text,receiver)):undefined)
      break
    }
    case 'MethodElem':
      if(context.owner?.kind==='接口'&&node.parent?.parent?.parent?.to===context.owner.to)
        declare(node.getChild('FieldName'),'方法')
      break
    case 'FieldDecl': {
      if(context.owner?.kind!=='结构体'||node.parent?.parent?.parent?.to!==context.owner.to)return
      const names=node.getChildren('FieldName')
      if(names.length)for(const name of names)declare(name,'字段')
      else declare(goType(child(node,'TypeName','QualifiedType','ParameterizedType')),'字段')
      break
    }
    case 'ConstSpec':case 'VarSpec':
      if(node.parent?.parent?.name==='SourceFile'||node.parent?.parent?.parent?.name==='SourceFile'){
        for(const name of node.getChildren('DefName')){
          if(nodeText(text,name)!=='_')declare(name,node.name==='ConstSpec'?'常量':'变量')
        }
      }
      break
  }
}

const phpDeclarations:Record<string,string>={
  ClassDeclaration:'类', InterfaceDeclaration:'接口', TraitDeclaration:'特征', EnumDeclaration:'枚举',
  EnumCase:'枚举成员', MethodDeclaration:'方法', FunctionDefinition:'函数'
}

function phpStructure(node:Node,context:Context){
  const {declare,enter,text}=context
  if(node.name==='NamespaceDefinition'){
    const name=child(node,'QualifiedName','Name')
    const block=node.getChild('Block')
    if(name)declare(name,'命名空间','')
    if(block)enter(node,name?nodeText(text,name).replaceAll('\\','.'):'','命名空间','')
    else context.qualified?.(node)
    return
  }
  const kind=phpDeclarations[node.name]
  if(kind){
    const name=node.getChild('Name')
    declare(name,kind)
    if(name&&node.name!=='EnumCase')enter(node,nodeText(text,name),kind)
  }
  if(node.name==='VariableDeclarator'){
    const kind=node.parent?.name==='PropertyDeclaration'?'字段':node.parent?.name==='ConstDeclaration'?'常量':undefined
    if(kind)declare(child(node,'Name','VariableName'),kind)
  }
}

const parsers:Record<string,{parser:Parser,visit:(node:Node,context:Context)=>void}>={
  js:{parser:javascriptLanguage.parser,visit:jsStructure},
  jsx:{parser:jsxLanguage.parser,visit:jsStructure},
  ts:{parser:typescriptLanguage.parser,visit:jsStructure},
  tsx:{parser:tsxLanguage.parser,visit:jsStructure},
  py:{parser:pythonLanguage.parser,visit:pythonStructure},
  rs:{parser:rustLanguage.parser,visit:rustStructure},
  go:{parser:goLanguage.parser,visit:goStructure},
  php:{parser:phpLanguage.parser,visit:phpStructure}
}
const aliases:Record<string,string>={mjs:'js',cjs:'js',mts:'ts',cts:'ts',pyi:'py',phtml:'php'}

function parseStructure(language:string,text:string,add:Add){
  const {parser,visit}=parsers[language]
  const scopes:Scope[]=[]
  const pending=new Map<number,Scope>()
  const pythonBindings=new Set<string>()
  let prefix:string|undefined
  const context:Context={
    text,
    declare(node,kind,container=fullName(context.owner)??prefix){
      if(!node)return
      const raw=nodeText(text,node)
      const quoted=/^['"].*['"]$/s.test(raw)
      if(!raw||(!quoted&&!namePattern.test(raw)&&node.name!=='QualifiedName'&&node.name!=='Number'))return
      const name=quoted?raw.slice(1,-1):raw.replaceAll('\\','.')
      if(!name)return
      if(language==='py'&&(kind==='变量'||kind==='字段')){
        const binding=qualify(container,name)
        if(pythonBindings.has(binding))return
        pythonBindings.add(binding)
      }
      add(name,kind,node.from+Number(quoted),container||undefined)
    },
    enter(node,name,kind,container=fullName(context.owner)??prefix){
      const scope={name,kind,container,to:node.to}
      if(node.from===position)scopes.push(scope)
      else pending.set(node.from,scope)
    },
    qualified(node){
      const name=child(node,'QualifiedName','Name','DefName')
      prefix=name?nodeText(text,name).replaceAll('\\','.'):undefined
    }
  }
  let position=0
  parser.parse(text).iterate({enter(cursor){
    position=cursor.from
    while(scopes.length&&scopes.at(-1)!.to<=position)scopes.pop()
    const scheduled=pending.get(position)
    if(scheduled){
      scopes.push(scheduled)
      pending.delete(position)
    }
    context.owner=scopes.at(-1)
    context.prefix=prefix
    visit(cursor.node,context)
  }})
}

type FallbackMatch={name:string,kind:string,offset:number,opens?:boolean}
function captured(match:RegExpExecArray,group:number,kind:string,opens?:boolean):FallbackMatch{
  return {name:match[group],kind,offset:match.indices![group][0],opens}
}

const identifier='[$_\\p{ID_Start}][$\\p{ID_Continue}]*'
const javaModifier='(?:public|protected|private|abstract|static|final|sealed|non-sealed|synchronized|native|strictfp|transient|volatile|default)'
const javaType=identifier+'(?:\\s*\\.\\s*'+identifier+')*(?:\\s*<[^;{}=]+?>)?(?:\\s*\\[\\s*\\])*'
const javaPreamble='(?:(?:'+javaModifier+'|@'+identifier+'(?:\\.'+identifier+')*(?:\\s*\\([^;{}]*?\\))?)\\s+)*'
const javaClass=new RegExp('^'+javaPreamble+'(class|interface|enum|record|@interface)\\s+('+identifier+')','du')
const javaMethod=new RegExp('^'+javaPreamble+'(?:<[^;{}=]+?>\\s*)?('+javaType+'\\s+)?('+identifier+')\\s*\\([^;{}]*\\)\\s*(?:throws\\s+[\\p{ID_Continue}$.,\\s]+)?$','du')
const javaField=new RegExp('^'+javaPreamble+javaType+'\\s+('+identifier+')\\s*(?:\\[\\s*\\]\\s*)*(?:$|=|,)','du')
const javaPackage=new RegExp('^package\\s+('+identifier+'(?:\\s*\\.\\s*'+identifier+')*)$','u')
const javaKinds:Record<string,string>={class:'类',interface:'接口',enum:'枚举',record:'记录','@interface':'注解'}
const protoContainer=new RegExp('^(message|enum|service|oneof)\\s+('+identifier+')$','du')
const protoMethod=new RegExp('^rpc\\s+('+identifier+')\\s*\\(','du')
const protoMember=new RegExp('(?:^|\\s)('+identifier+')\\s*=\\s*-?\\d+(?:\\s*\\[|$)','du')
const protoKinds:Record<string,string>={message:'消息',enum:'枚举',service:'服务',oneof:'字段组'}
const maskedTokens=/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\\r\n])*"?|'(?:\\[\s\S]|[^'\\\r\n])*'?/g

function fallbackStructure(language:string,text:string,add:Add){
  const masked=text.replace(maskedTokens,value=>value.replace(/[^\r\n]/g,' '))
  const braces=/[{};()[\]]/g
  const owners:(FallbackMatch|undefined)[]=[]
  let start=0,nesting=0,prefix:string|undefined
  for(const token of masked.matchAll(braces)){
    const delimiter=token[0]
    if(delimiter==='('||delimiter==='['){nesting++;continue}
    if(delimiter===')'||delimiter===']'){nesting=Math.max(0,nesting-1);continue}
    if(nesting)continue
    const raw=masked.slice(start,token.index)
    const header=raw.trim()
    const base=start+raw.length-raw.trimStart().length
    start=token.index+1
    if(delimiter==='}'){owners.pop();continue}
    const owner=owners.at(-1)
    let match:RegExpExecArray|null
    let declaration:FallbackMatch|undefined
    if(delimiter===';'&&!owners.length&&(match=javaPackage.exec(header))){
      prefix=match[1].replace(/\s/g,'')
      continue
    }
    if(language==='java'){
      if(delimiter==='{'&&(!owners.length||owner?.opens)&&(match=javaClass.exec(header)))
        declaration=captured(match,2,javaKinds[match[1]],true)
      else if(owner?.opens&&(match=javaMethod.exec(header))&&(match[1]||match[2]===owner.name))
        declaration=captured(match,2,!match[1]?'构造方法':'方法')
      else if(owner?.opens&&(match=javaField.exec(header)))
        declaration=captured(match,1,'字段')
    }else{
      if(delimiter==='{'&&(!owners.length||owner?.opens)&&(match=protoContainer.exec(header)))
        declaration=captured(match,2,protoKinds[match[1]],true)
      else if(owner?.kind==='服务'&&(match=protoMethod.exec(header)))
        declaration=captured(match,1,'远程过程')
      else if(delimiter===';'&&owner?.opens&&!/^(?:option|reserved|extensions)\b/.test(header)&&(match=protoMember.exec(header)))
        declaration=captured(match,1,owner.kind==='枚举'?'枚举成员':'字段')
    }
    if(declaration){
      const container=[prefix,...owners.map(parent=>parent?.name)].filter(Boolean).join('.')
      add(declaration.name,declaration.kind,base+declaration.offset,container||undefined)
    }
    if(delimiter==='{')owners.push(declaration?.opens?declaration:undefined)
  }
}

export function extractSymbols(path:string,text:string):StructureSymbol[]{
  const extension=/\.([^./\\]+)$/.exec(path.toLowerCase())?.[1]??''
  const language=Object.hasOwn(aliases,extension)?aliases[extension]:extension
  const entries:Entry[]=[]
  const add:Add=(name,kind,offset,container)=>entries.push(container?{name,kind,offset,container}:{name,kind,offset})
  if(Object.hasOwn(parsers,language))parseStructure(language,text,add)
  else if(language==='java'||language==='proto')fallbackStructure(language,text,add)
  else if(/^(vue|svelte|swift|kt|kts|cs|cpp|cxx|h|hpp|scala|rb|lua|dart)$/.test(language)){
    // Preserve lightweight offline navigation for source formats without a local syntax tree.
    const kinds:Record<string,string>={class:'类',interface:'接口',enum:'枚举',struct:'结构体',type:'类型',
      trait:'特征',namespace:'命名空间',const:'常量',let:'变量',var:'变量'}
    return text.split(/\r\n?|\n/).flatMap((row,i)=>{
      const symbol=lineSymbol(row)
      if(!symbol)return []
      const keyword=row.slice(0,symbol.character).trimEnd().split(/\s+/).at(-1)!
      return [{...symbol,kind:kinds[keyword]??'函数',line:i+1}]
    })
  }
  const newlines=/\r\n?|\n/g
  let line=1
  let start=0
  let next=newlines.exec(text)
  return entries.sort((a,b)=>a.offset-b.offset).map(({offset,...symbol})=>{
    while(next&&next.index<offset){
      line++
      start=next.index+next[0].length
      next=newlines.exec(text)
    }
    return {...symbol,line,character:offset-start}
  })
}
