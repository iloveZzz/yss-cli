import { parse } from '@babel/parser'
import { javaTestSource } from './home-assertions.js'
import { identifier, inert, type ServiceTarget } from './generated-program.js'

export type Callable = {
  file:string; name:string; aliases:string[]; member:string; args:string[]
  java?:{owner:string;types:string[]}
}
export type Route = {
  file:string;method:'GET'|'POST';path:string;labels:string[];params:string[]
  target:ServiceTarget
}
export type Application = {module:string;application:string;postgres:boolean}
export type ModuleBindings = {functions:Callable[];routes:Route[]}
type Statement=ReturnType<typeof parse>['program']['body'][number]
type Expr=Extract<Statement,{type:'ExpressionStatement'}>['expression']
const short=(s:string)=>s.trim().replace(/^[*/\s]+/,'').replace(/[.。]$/,'')
function aliases(comment?:string) {
  if (!comment) return []
  return comment.split(/\r?\n/).map(short).filter(line=>line.length>=3 && line.length<=80 &&
    !/^@/.test(line) && inert(line)).slice(0,3)
}
export const safeRoute=(path:string)=>/^\/(?:[a-zA-Z0-9_-]+|\{[a-zA-Z]\w*\}|:[a-zA-Z]\w*)(?:\/(?:[a-zA-Z0-9_-]+|\{[a-zA-Z]\w*\}|:[a-zA-Z]\w*)){0,8}$/.test(path) &&
  !/\/(?:admin|internal|management|actuator|login|logout|auth|credentials|password|secret|token|sessions?|keys?)(?:\/|$)/i.test(path)

// A plain exported Node HTTP handler also works without Express. Accept
// only an explicit conjunction on this handler's method and URL, never
// arbitrary strings in comments, nested callbacks or response bodies.
function routeFor(condition:Expr,request:string) {
  if (condition.type!=='LogicalExpression' || condition.operator!=='&&') return
  const field=(expr:Expr,name:string)=>{
    if (expr.type!=='BinaryExpression' || expr.operator!=='===' || expr.right.type!=='StringLiteral') return
    const key=expr.left
    if (key.type==='MemberExpression' && !key.computed && key.object.type==='Identifier' && key.object.name===request &&
        key.property.type==='Identifier' && key.property.name===name) return expr.right.value
  }
  const method=field(condition.left,'method')??field(condition.right,'method')
  const path=field(condition.left,'url')??field(condition.right,'url')
  if ((method==='GET' || method==='POST') && path && safeRoute(path)) return {method,path} as const
}

// Infer input field names only from direct reads by this literal handler.
// The operation and expected result still have to come from the Spec.
function fieldsFor(handler:unknown,section:'body'|'query') {
  const names=new Set<string>()
  if (!handler || typeof handler!=='object' || !('type' in handler) ||
      handler.type!=='FunctionExpression' && handler.type!=='ArrowFunctionExpression') return []
  const fn=handler as Extract<Expr,{type:'FunctionExpression'|'ArrowFunctionExpression'}>
  const first=fn.params[0]
  if (first?.type!=='Identifier') return []
  const queue:unknown[]=[fn.body]
  let budget=2500
  while (queue.length) {
    if (--budget<0) return []
    const item=queue.pop()
    if (!item || typeof item!=='object') continue
    if (Array.isArray(item)) { for (const n of item) queue.push(n); continue }
    if (!('type' in item)) continue
    const node=item as Expr
    if (node.type==='FunctionExpression' || node.type==='ArrowFunctionExpression') continue
    if (node.type==='MemberExpression' && !node.computed && node.property.type==='Identifier' &&
        node.object.type==='MemberExpression' && !node.object.computed && node.object.property.type==='Identifier' &&
        node.object.object.type==='Identifier' && node.object.object.name===first.name &&
        node.object.property.name===section && identifier(node.property.name)) names.add(node.property.name)
    for (const value of Object.values(node)) if (value && typeof value==='object') queue.push(value)
  }
  return [...names].sort()
}

export function scriptSymbols(file:string,text:string):ModuleBindings {
  const functions:Callable[]=[],routes:Route[]=[]
  const out={functions,routes}
  if (!/\b(?:export|exports)\b/.test(text)) return out
  const code=parse(text,{sourceType:'unambiguous',plugins:['typescript','jsx','decorators-legacy']}).program.body
  const exports=new Map<string,string>()
  const declarations=new Map<string,{args:string[];aliases:string[]}>()
  const services:{owner:string;method:'GET'|'POST';path:string;labels:string[];params?:string[]}[]=[]
  function capture(name:string,value:Expr | Extract<Statement,{type:'FunctionDeclaration'}>,comments:string[]) {
    if (!identifier(name) || !['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(value.type) ||
        !('params' in value) || value.params.length>8 || 'generator' in value && value.generator) return
    const args=value.params.map(p=>p.type==='Identifier'?p.name:p.type==='ObjectPattern'?'{}':'')
    if (!args.length || args.some(a=>a!=='{}' && !identifier(a))) return
    if (args.length===2 && ['request','req'].includes(args[0]) && ['response','res'].includes(args[1]) &&
        value.body.type==='BlockStatement') {
      for (const stmt of value.body.body) {
        if (stmt.type!=='IfStatement') continue
        const route=routeFor(stmt.test,args[0])
        if (route) services.push({owner:name,...route,labels:aliases(stmt.leadingComments?.at(-1)?.value)})
      }
    }
    declarations.set(name,{args,aliases:comments})
  }
  const expose=(member:string,value:Expr,comments:string[])=>{
    if (value.type==='Identifier') exports.set(value.name,member)
    else { capture(member,value,comments); exports.set(member,member) }
  }
  for (const stmt of code) {
    const comments=aliases(stmt.leadingComments?.at(-1)?.value)
    const exported=stmt.type==='ExportNamedDeclaration' || stmt.type==='ExportDefaultDeclaration'
    const node=exported?stmt.declaration:stmt
    if (node?.type==='FunctionDeclaration') {
      const name=node.id?.name??'default'
      capture(name,node,comments)
      if (exported) exports.set(name,stmt.type==='ExportDefaultDeclaration'?'default':name)
    } else if (node?.type==='VariableDeclaration') {
      for (const decl of node.declarations) {
        if (decl.id.type!=='Identifier' || !decl.init) continue
        const name=decl.id.name
        capture(name,decl.init,comments)
        if (exported) exports.set(name,name)
      }
    } else if (stmt.type==='ExportDefaultDeclaration' && stmt.declaration.type!=='ClassDeclaration' &&
        stmt.declaration.type!=='FunctionDeclaration' && stmt.declaration.type!=='TSDeclareFunction') expose('default',stmt.declaration,comments)
    if (stmt.type==='ExportNamedDeclaration' && !stmt.source && stmt.exportKind!=='type') {
      for (const s of stmt.specifiers) if (s.type==='ExportSpecifier' && s.exported.type==='Identifier')
        exports.set(s.local.name,s.exported.name)
    }
    if (stmt.type!=='ExpressionStatement') continue
    const e=stmt.expression
    if (e.type==='AssignmentExpression' && e.operator==='=' && e.left.type==='MemberExpression') {
      const lhs=text.slice(e.left.start!,e.left.end!)
      const match=/^(?:module\.)?exports\.([A-Za-z]\w*)$/.exec(lhs)
      if (match) expose(match[1],e.right,comments)
      if (lhs==='module.exports') {
        if (e.right.type==='ObjectExpression') {
          for (const property of e.right.properties) if (property.type==='ObjectProperty' && !property.computed &&
              property.key.type==='Identifier' && property.value.type==='Identifier')
            exports.set(property.value.name,property.key.name)
        } else expose('default',e.right,comments)
      }
    }
    if (e.type==='CallExpression' && e.callee.type==='MemberExpression' && !e.callee.computed &&
        e.callee.object.type==='Identifier' && e.callee.property.type==='Identifier' &&
        ['get','post'].includes(e.callee.property.name) && e.arguments.length>=2 &&
        e.arguments[0].type==='StringLiteral' && safeRoute(e.arguments[0].value))
      services.push({owner:e.callee.object.name,method:e.callee.property.name==='post'?'POST':'GET',path:e.arguments[0].value,
        labels:comments,params:fieldsFor(e.arguments.at(-1),e.callee.property.name==='post'?'body':'query')})
  }
  for (const [name,member] of exports) {
    if (!identifier(name) || !identifier(member)) continue
    const fn=declarations.get(name)
    const handlers=services.filter(item=>item.owner===name)
    if (fn && !handlers.length && !['req','request','ctx'].includes(fn.args[0]))
      functions.push({file,name,member,...fn})
    if (!/\b(?:listen|connect)\s*\(/.test(text)) for (const h of handlers)
      routes.push({file,method:h.method,path:h.path,labels:h.labels,params:h.params??[],target:{server:'node',member}})
  }
  return out
}

export function springApplication(file:string,text:string):Omit<Application,'postgres'>|undefined {
  if (!/@SpringBootApplication\b/.test(text)) return
  const {code}=javaTestSource(text)
  const namespace=/\bpackage\s+([\w.]+)\s*;/.exec(code)?.[1]
  const name=/@SpringBootApplication\b[^{};]*?\bclass\s+(\w+)/.exec(code)?.[1]
  if (!name || !namespace || !namespace.split('.').every(identifier) || !identifier(name)) return
  return {application:namespace+'.'+name,module:file.split('src/main/java/')[0].replace(/\/$/,'')}
}

const primitive=new Set(['String','boolean','int','long','double','Integer','Boolean','Long','Double'])
function mapping(line:string) {
  const match=/@(?:Request|Get|Post)Mapping\s*\(\s*(?:(?:value|path)\s*=\s*)?"(\/[A-Za-z0-9_{}\/-]*)"\s*\)/.exec(line)
  return match?.[1]
}

export function javaSymbols(file:string,text:string,apps:Application[]):ModuleBindings {
  const functions:Callable[]=[],routes:Route[]=[]
  const out={functions,routes}
  if (!/\bstatic\b|@RestController\b/.test(text)) return out
  const {code,simulated}=javaTestSource(text)
  const namespace=/\bpackage\s+([\w.]+)\s*;/.exec(code)?.[1]
  const name=/\bpublic\s+(?:final\s+)?class\s+(\w+)/.exec(code)?.[1]
  if (!name || !namespace || !identifier(name) || !namespace.split('.').every(identifier) ||
      !file.endsWith('/'+namespace.replaceAll('.','/')+'/'+name+'.java')) return out
  const owner=namespace+'.'+name
  for (const m of code.matchAll(/\bpublic\s+static\s+(?:final\s+)?(\w+)\s+(\w+)\s*\(([^(){}]{1,320})\)\s*\{/g)) {
    if (!primitive.has(m[1]) || !identifier(m[2])) continue
    const params=m[3].split(',').map(p=>p.trim().replace(/^final\s+/,'').split(/\s+/))
    if (params.length>8 || params.some(p=>p.length!==2 || !primitive.has(p[0]) || !identifier(p[1]))) continue
    const comment=/(?:\/\*\*?([^/*]{1,150})\*\/|\/\/([^\n]*))\s*$/.exec(text.slice(Math.max(0,m.index-240),m.index))
    functions.push({file,name:m[2],member:m[2],aliases:aliases(comment?.[1]??comment?.[2]),args:params.map(p=>p[1]),
      java:{owner,types:params.map(p=>p[0])}})
  }
  if (simulated || !/@RestController\b/.test(code)) return out
  const candidates=apps.filter(a=>namespace===a.application.slice(0,a.application.lastIndexOf('.')) ||
    namespace.startsWith(a.application.slice(0,a.application.lastIndexOf('.')+1)))
  if (candidates.length!==1) return out
  const at=code.indexOf('class '+name)
  const root=code.slice(0,at).search(/@RequestMapping\b/)
  const base=root<0?'':mapping(text.slice(root,at))
  if (at<0 || base===undefined) return out
  for (const m of code.matchAll(/@(Get|Post)Mapping\b/g)) {
    const end=code.indexOf('{',m.index)
    if (end<0 || end-m.index>1400) continue
    const header=text.slice(m.index,end)
    const suffix=mapping(header)??(/^@\w+Mapping\s+(?!\()/.test(header)?'':undefined)
    if (suffix===undefined) continue
    const path=(base+suffix).replaceAll('//','/')
    if (!safeRoute(path)) continue
    const summary=/@Operation\s*\(\s*summary\s*=\s*"([^"]+)"/.exec(text.slice(Math.max(at,code.lastIndexOf('}',m.index)),end))?.[1]
    const params=[...header.matchAll(/@RequestParam(?:\s*\(\s*(?:(?:value|name)\s*=\s*)?"(\w+)"\s*\))?\s+(?:final\s+)?\w+\s+(\w+)/g)].map(p=>p[1]??p[2])
    routes.push({file,method:m[1]==='Get'?'GET':'POST',path,params,labels:aliases(summary),target:{server:'spring',...candidates[0]}})
  }
  return out
}
