import { randomBytes } from 'node:crypto'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sha256 } from '../../../protocol.js'
import { productionFile } from './generated-inventory.js'
import { probe } from './generated-probe.js'
import { invokeJava } from './generated-java.js'
import { matches, describeProgram, programKey, render, readField, validData, type Program } from './generated-program.js'
import { runHomeCommand } from './home-command.js'
import { checkout, type Source } from './scenario-copy.js'
import type { LocalFinding, ScriptSelection } from './local-recheck-types.js'

type Result={fault?:string;value?:unknown;before?:unknown[];after?:unknown[]}
type Local=Exclude<Program,{engine:'http'}>
const unavailable='没有取得完整的业务结果，暂未收录本次用例。'
const blocked=(detail:string):LocalFinding=>({state:'blocked',cases:[],detail})

export const scriptInput=(file:string)=>file==='package.json'||productionFile(file) && !file.endsWith('.java')

export async function isolateScripts(source:Source,root:string,signal:AbortSignal) {
  const files=new Set([...source.files].filter(scriptInput))
  await checkout({root:source.root,files},root,/./,signal)
  const deps=join(source.root,'node_modules')
  if (await realpath(deps).catch(()=>'')!==deps) return []
  await symlink(deps,join(root,'node_modules'))
  return [deps]
}

async function observeJs(root:string,p:Local,modules:string[],tag:string,signal:AbortSignal,check:()=>Promise<void>) {
  const readOnly=[...modules]
  const dom=p.engine==='dom'
  const libs=dom?await realpath(fileURLToPath(new URL('../../../../node_modules/',import.meta.url))):undefined
  if (libs) readOnly.push(libs)
  const request=dom ? {
    dom:join(libs!,'jsdom'),rows:p.examples.map(row=>({actions:row.actions,reads:row.checks.map(({label,read})=>({label,read}))})),
  } : {member:p.member,rows:p.examples.map(({args})=>({args}))}
  const data=JSON.stringify({engine:p.engine,tag,file:p.file,...request})
  const path=join(root,'workbench-input.json')
  await writeFile(path,data,{mode:0o600})
  const result=await runHomeCommand(root,['node','--max-old-space-size=384','workbench-probe.mjs'],signal,check,
    {observationOnly:true,testRunner:true,timeoutMs:35000,serviceFixture:{readOnly,env:{},ports:[]}})
  if (result.code!==0 || result.reason || result.signal || result.truncated) return
  const lines=result.output.split(/\r?\n/).filter(s=>s.startsWith(tag))
  if (lines.length!==1 || lines[0].length>65580) return
  const values:unknown=JSON.parse(lines[0].slice(tag.length))
  if (Array.isArray(values)) return values as Result[]
}

// Only report approved expected literals or bounded numeric observations.
// Never forward process output, arbitrary DOM text or unexpected service data.
export function received(value:unknown) {
  if (typeof value==='number' && validData(value) || typeof value==='boolean' || value===null) return String(value)
  return value===undefined?'缺少预期字段':'与预期不符'
}

function evaluate(p:Local,rows:Result[]|undefined):LocalFinding {
  if (!rows || rows.length!==p.examples.length) return blocked(unavailable)
  const labels=describeProgram(p)
  const cases:string[]=[]
  let failed=false,unsafe=false
  for (const [index,row] of rows.entries()) {
    const label=labels[index]
    if (!row || row.fault==='control') return blocked('页面控件或运行依赖与生成时不一致，已暂停收录。')
    if (row.fault) return blocked('调用业务入口时发生异常，暂未取得可比较的结果。')
    const readings:string[]=[]
    let ok=true
    if (p.engine==='dom') {
      const {after,before}=row
      const checks=p.examples[index].checks
      if (!Array.isArray(before) || !Array.isArray(after) || checks.length!==before.length || checks.length!==after.length)
        return blocked(unavailable)
      // A pre-existing success banner or an absent label never demonstrates
      // that the operation had the requested effect.
      let changed=false
      for (const [i,c] of checks.entries()) {
        if (typeof after[i]!==typeof c.expected) return blocked(unavailable)
        if (before[i]!==after[i]) changed=true
        if ((c.read==='visible'||c.read==='contains') && c.expected && before[i]===true) unsafe=true
        if (after[i]!==c.expected) {ok=false;readings.push('第 '+(i+1)+' 项不符')}
      }
      if (!changed && ok) unsafe=true
      if (ok) readings.push('操作后 '+checks.length+' 项相符')
    } else {
      if (!Object.hasOwn(row,'value') || !validData(row.value)) return blocked(unavailable)
      for (const c of p.examples[index].checks) {
        if (!matches(row.value,c)) {ok=false;readings.push(received(readField(row.value,c)))}
        else readings.push(render(c.expected))
      }
    }
    cases.push(label+'　'+(ok?'实测':'未通过，实测')+' '+readings.join('，'))
    if (!ok) failed=true
  }
  if (unsafe && !failed) return blocked('预期内容已存在或操作前后没有变化，暂不能确认操作生效。')
  const checks=p.examples.reduce((n,r)=>n+r.checks.length,0)
  return {state:failed?'failed':'tested',cases,digest:sha256(JSON.stringify([programKey(p),rows])),
    detail:failed?'实际结果与规格不符，已保留反例。':'已运行 '+rows.length+' 组用例，'+checks+' 项断言成立。'}
}

export async function runGenerated(source:Source,selections:ScriptSelection[],signal:AbortSignal,check:()=>Promise<void>) {
  const results=new Map<string,LocalFinding>()
  const entries=selections.flatMap(s=>s.program && s.program.engine!=='http'?[{id:s.id,program:s.program}]:[])
  if (!entries.length) return results
  const root=await mkdtemp(join(await realpath(tmpdir()),'yss-cases-run-'))
  try {
    await check()
    const modules=entries.some(e=>e.program.engine!=='java') ? await isolateScripts(source,root,signal) : []
    if (entries.some(e=>e.program.engine==='java')) {
      const files=new Set([...source.files].filter(f=>f.endsWith('.java') && productionFile(f)))
      await checkout({root:source.root,files},root,/\.java$/,signal)
    }
    await writeFile(join(root,'workbench-probe.mjs'),probe,{flag:'wx',mode:0o600})
    const batch=new Map<string,LocalFinding>()
    for (const {id,program:p} of entries) {
      await check()
      if (!source.files.has(p.file) || !productionFile(p.file)) {results.set(id,blocked(unavailable));continue}
      const stamp=programKey(p)
      const previous=batch.get(stamp)
      if (previous) {results.set(id,previous);continue}
      const tag='YSS'+randomBytes(16).toString('hex')
      let reading:LocalFinding
      try {
        const rows=p.engine==='java'?await invokeJava(root,p,tag,signal,check):await observeJs(root,p,modules,tag,signal,check)
        reading=evaluate(p,rows)
      } catch {
        signal.throwIfAborted()
        reading=blocked(unavailable)
      }
      await check()
      batch.set(stamp,reading)
      results.set(id,reading)
    }
  } finally { await rm(root,{recursive:true,force:true,maxRetries:2}) }
  return results
}
