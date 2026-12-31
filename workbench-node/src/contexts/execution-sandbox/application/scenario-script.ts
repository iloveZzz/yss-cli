import { parse } from '@babel/parser'
import { format } from 'node:util'
import { sha256 } from '../../../protocol.js'
import { testClauseIds } from '../../../protocol/spec-reader.js'
import { safeText } from '../worktree/verification-sources.js'
import { tableShape, type DataRow, type Example, type Scalar, type Table } from './scenario-pattern.js'
import type { Assertion } from './home-assertions.js'

type Statement = ReturnType<typeof parse>['program']['body'][number]
type Expr = Extract<Statement,{type:'ExpressionStatement'}>['expression']
type Call = Extract<Expr,{type:'CallExpression'}>
type Arg = Call['arguments'][number]
type Parameter = Scalar | DataRow
type LiteralTable = Extract<Expr,{type:'ArrayExpression'}>
function unwrap(value:Arg|null|undefined) {
  while (value?.type==='TSAsExpression' || value?.type==='TSSatisfiesExpression' || value?.type==='TSTypeAssertion')
    value=value.expression
  return value
}

// Resolve only visible, literal const tables. Never follow imports or call a
// builder. A generated row at a named call site leaves shared data untouched.
function table(value:Arg,constants:Map<string,LiteralTable>) {
  const arg=unwrap(value)
  if (arg?.type==='Identifier' && arg.start!=null && arg.end!=null) {
    const literal=constants.get(arg.name)
    if (literal) return {offset:arg.start,end:arg.end,rows:literal.elements}
  }
  if (arg?.type!=='ArrayExpression' || arg.start==null || arg.elements.length>128) return
  const rows=arg.elements.flatMap(e=>{
    if (e?.type!=='SpreadElement' || e.argument.type!=='Identifier') return [e]
    return constants.get(e.argument.name)?.elements??[e]
  })
  return {offset:arg.start+1,rows}
}
export type ScriptCase = {
  file:string; name:string; suite:string[]; labels:string[]; assertions:Assertion[]; example?:Example
}

export function labels(text:string) {
  const result = new Set(testClauseIds(text))
  for (const match of text.toUpperCase().matchAll(/\b(AC-[A-Z0-9_-]*?-)(\d+)((?:、\d+)+)(?=\s|$)/g))
    for (const suffix of match[3].slice(1).split('、'))
      if (suffix.length === match[2].length) result.add(match[1] + suffix)
  return [...result]
}

function literal(arg:Arg|null):Scalar|undefined {
  if (arg?.type==='StringLiteral' || arg?.type==='NumericLiteral' || arg?.type==='BooleanLiteral') return arg.value
  if (arg?.type==='TemplateLiteral' && !arg.expressions.length) return arg.quasis[0].value.cooked ?? undefined
}

// Expand only closed tables of literals. Never evaluate a project expression,
// getter, import, tag, user-provided format function or package configuration.
function parameter(arg:Arg|null):Parameter|undefined {
  if (arg?.type==='ArrayExpression') {
    const args=arg.elements.map(literal)
    if (args.every((v):v is Scalar=>v!==undefined)) return args
  }
  if (arg?.type==='ObjectExpression') {
    const entries:[string,Scalar][]=[]
    for (const prop of arg.properties) {
      if (prop.type!=='ObjectProperty' || prop.computed || !('value' in prop.value)) return
      const key=prop.key.type==='Identifier'?prop.key.name:prop.key.type==='StringLiteral'?prop.key.value:''
      if (!/^[A-Za-z]\w*$/.test(key) || entries.some(([name])=>name===key)) return
      const v=literal(prop.value)
      if (v===undefined) return
      entries.push([key,v])
    }
    return Object.fromEntries(entries) as Record<string,Scalar>
  }
  return literal(arg)
}

function expand(name:string,arg:Arg|null,index:number) {
  const value=parameter(arg)
  if (value===undefined) return
  const values=Array.isArray(value)?value:[value]
  let i=0,ok=true
  const text=name.replace(/%[sdijoOf#%]|\$(?:#|[A-Za-z]\w*)/g,tag=>{
    if (tag==='%#' || tag==='$#') return String(index)
    if (tag==='%%') return '%'
    if (tag.startsWith('$')) {
      if (typeof value==='object' && !Array.isArray(value) && Object.hasOwn(value,tag.slice(1)))
        return String(value[tag.slice(1)])
    } else if (i<values.length) return format(tag,values[i++])
    ok=false
    return ''
  })
  return ok ? text : undefined
}

function directAssertion(expression:Expr) {
  const expr=expression.type==='AwaitExpression'?expression.argument:expression
  if (expr.type!=='CallExpression') return false
  let target=expr.callee
  if (target.type==='MemberExpression' && !target.computed && target.object.type==='Identifier' &&
      target.object.name==='assert' && target.property.type==='Identifier' && !['fail','ifError'].includes(target.property.name))
    return expr.arguments.some(a=>literal(a)===undefined && a.type!=='NullLiteral')
  while (target.type==='MemberExpression' && !target.computed) {
    const obj:Expr=target.object
    if (obj.type==='CallExpression' && obj.callee.type==='Identifier' && obj.callee.name==='expect')
      return !!obj.arguments.length && literal(obj.arguments[0])===undefined && obj.arguments[0].type!=='NullLiteral'
    target=obj
  }
  return target.type==='Identifier' && target.name==='assert' && !!expr.arguments.length &&
    literal(expr.arguments[0])===undefined && expr.arguments[0].type!=='NullLiteral'
}

// Extending a literal table requires a direct comparison against its second
// column. A callback that ignores its input, or asserts its own expected
// value, is not a reusable driver.
function compares(fn:Extract<Arg,{type:'FunctionExpression'|'ArrowFunctionExpression'}>,expressions:Expr[],keys?:string[]) {
  const params=fn.params
  const object=params.length===1 && params[0].type==='ObjectPattern'?params[0]:undefined
  if (keys && (!object || object.properties.length!==2 || !object.properties.every(prop=>
      prop.type==='ObjectProperty' && prop.shorthand && prop.key.type==='Identifier' && keys.includes(prop.key.name)))) return false
  const names=keys ?? params.flatMap(p=>p.type==='Identifier'?[p.name]:[])
  if (names.length!==2 || (!keys && params.length!==2)) return false
  const [input,expected]=names
  return expressions.some(raw=>{
    const expr=raw.type==='AwaitExpression'?raw.argument:raw
    if (expr.type!=='CallExpression' || expr.arguments.length!==1 || expr.arguments[0].type!=='Identifier' ||
        expr.arguments[0].name!==expected || expr.callee.type!=='MemberExpression' || expr.callee.computed ||
        expr.callee.property.type!=='Identifier' || !['toBe','toEqual','toStrictEqual'].includes(expr.callee.property.name)) return false
    const matcher=expr.callee.object
    if (matcher.type!=='CallExpression' || matcher.callee.type!=='Identifier' || matcher.callee.name!=='expect') return false
    const arg=matcher.arguments[0]
    const subject=arg?.type==='AwaitExpression'?arg.argument:arg
    return subject?.type==='CallExpression' && subject.arguments.length===1 &&
      subject.arguments[0].type==='Identifier' && subject.arguments[0].name===input &&
      (subject.callee.type==='Identifier' || subject.callee.type==='MemberExpression')
  })
}

// A case must actually be registered by the suite and have a top-level
// observation. A matching comment, helper, conditional or suite is insufficient.
export function scriptCases(file:string,source:string,collect?:Table[]):ScriptCase[] {
  const tables:Table[]=[]
  const entries:ScriptCase[]=[]
  const lines=source.split('\n')
  const names=new Set<string>()
  let excluded=false
  function visit(body:Statement[],suite:string[],inheritedTables=new Map<string,LiteralTable>()) {
    const constants=new Map(inheritedTables)
    for (const statement of body) {
      if (statement.type==='VariableDeclaration') for (const decl of statement.declarations) {
        if (decl.id.type!=='Identifier') continue
        const value=unwrap(decl.init)
        if (statement.kind==='const' && value?.type==='ArrayExpression' && value.elements.length<=128 &&
            value.elements.every(e=>parameter(e)!==undefined)) constants.set(decl.id.name,value)
        else constants.delete(decl.id.name)
      }
      if (statement.type!=='ExpressionStatement' || statement.expression.type!=='CallExpression') continue
      const call=statement.expression
      const member=call.callee.type==='CallExpression'?call.callee.callee:call.callee
      const kind=member.type==='MemberExpression'?member.object:member
      if (kind.type!=='Identifier' || !['it','test','describe','suite'].includes(kind.name)) continue
      const each=member.type==='MemberExpression' && !member.computed && member.property.type==='Identifier' &&
        member.property.name==='each' && call.callee.type==='CallExpression' && call.callee.arguments[0]
      if (member.type==='MemberExpression' && !each) { excluded=true;continue }
      const name=literal(call.arguments[0])
      const fn=call.arguments[1]
      if (typeof name!=='string' || (fn?.type!=='ArrowFunctionExpression' && fn?.type!=='FunctionExpression')) continue
      if (kind.name==='describe' || kind.name==='suite') {
        if (!each && fn.body.type==='BlockStatement' && suite.length<8 && safeText(name)) visit(fn.body.body,[...suite,name],constants)
        continue
      }
      const expressions=fn.body.type==='BlockStatement'
        ? fn.body.body.flatMap(s=>s.type==='ExpressionStatement'?[s.expression]:[]):[fn.body]
      const assertions=expressions.flatMap(expr=>{
        if (!expr.loc || !directAssertion(expr)) return []
        const line=expr.loc.start.line
        return [{line,id:sha256(JSON.stringify([file,line,lines[line-1]])).slice(0,16)}]
      }).slice(0,128)
      const data=each && table(each,constants)
      const titles=!each?[name]:data && data.rows.length<=128
        ? data.rows.map((arg,i)=>expand(name,arg,i)):[]
      if (titles.some(t=>!t || !safeText(t) || t.length>300 || /[\r\n]| # (?:time|SKIP|TODO)/i.test(t))) continue
      const inherited=labels(suite.join(' '))
      if (collect && data && titles.length &&
          assertions.length && !inherited.length && !labels(name).length && /['"]vitest['"]/.test(source)) {
        const values=data.rows.map(parameter)
        if (values.every((v):v is DataRow=>!!v && typeof v==='object')) {
          const shape=tableShape(name,values)
          if (shape && compares(fn,expressions,shape.keys)) tables.push({...shape,file,suite,name,
            offset:data.offset,end:data.end,digest:sha256(source),assertions})
        }
      }
      for (const title of titles) {
        if (!title) continue
        if (names.has(title)) excluded=true
        names.add(title)
        const own=labels(title)
        entries.push({file,name:title,suite,labels:own.length ? own : inherited.length===1 ? inherited : [],assertions})
      }
      if (entries.length>1000) {excluded=true;return}
    }
  }
  try {
    const tree=parse(source,{sourceType:'unambiguous',plugins:/x$/.test(file)?['typescript','jsx']:['typescript']})
    visit(tree.program.body,[])
  } catch { return [] }
  if (excluded) return []
  collect?.push(...tables)
  return entries
}
