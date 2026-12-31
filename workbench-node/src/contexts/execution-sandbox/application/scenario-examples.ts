import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sha256 } from '../../../protocol.js'
import { checkout, type Source } from './scenario-copy.js'
import { scriptCases, type ScriptCase } from './scenario-script.js'
import type { Table } from './scenario-pattern.js'
import { runHomeCommand } from './home-command.js'

// Inject inert JSON into an existing, AST-verified literal array. Leave the
// fixture, callback, assertions, and all original examples intact. The
// scratch checkout is read-only while exercising the new rows.
function extend(file:string,source:string,examples:ScriptCase[]) {
  const tables:Table[]=[]
  const old=scriptCases(file,source,tables)
  const rows=new Map<number,Map<string,string>>()
  for (const {example,name} of examples) {
    if (!example || old.some(c=>c.name===name) || !tables.some(t=>
        t.digest===example.digest && t.offset===example.offset && t.file===file)) return
    const batch=rows.get(example.offset)??new Map<string,string>()
    const data=JSON.stringify(example.data)
    if (batch.has(name) && batch.get(name)!==data || data.length>512) return
    batch.set(name,data)
    rows.set(example.offset,batch)
  }
  let expanded=source
  for (const [at,batch] of [...rows.entries()].sort(([a],[b])=>b-a)) {
    const end=tables.find(t=>t.offset===at)?.end
    const data=[...batch.values()].join(',')+','
    if (end!==undefined) {
      const name=source.slice(at,end)
      if (!/^[a-zA-Z_$][\w$]*$/.test(name)) return
      expanded=expanded.slice(0,at)+'['+data+'...'+name+']'+expanded.slice(end)
    } else {
      if (source[at-1]!=='[') return
      expanded=expanded.slice(0,at)+data+expanded.slice(at)
    }
  }
  const current=scriptCases(file,expanded)
  if (expanded.length>1024*1024 || current.length!==old.length+new Set(examples.map(c=>c.name)).size ||
      !examples.every(c=>current.some(x=>x.name===c.name && x.assertions.length))) return
  return expanded
}

const allowed=/^(?:(?:src|lib|app|test|tests|__tests__|tooling)\/|(?:package\.json|tsconfig[^/]*\.json|(?:vite|vitest)\.config\.[cm]?[jt]s|[^/]+\.(?:test|spec)\.[cm]?[jt]sx?)$)/
export async function runExamples(workspace:Source,file:string,examples:ScriptCase[],argv:string[],
  signal:AbortSignal,check:()=>Promise<void>) {
  const modules=join(workspace.root,'node_modules')
  if (!examples.length || examples.length>200 || !allowed.test(file) || !workspace.files.has(file) ||
      await realpath(modules)!==modules || argv[1]!=='node_modules/vitest/vitest.mjs') return
  const root=await mkdtemp(join(await realpath(tmpdir()),'yss-scenario-'))
  try {
    await checkout(workspace,root,allowed,signal)
    const copy=join(root,file)
    const original=await readFile(copy,'utf8')
    if (sha256(original)!==examples[0].example?.digest) return
    const extended=extend(file,original,examples)
    if (!extended) return
    await writeFile(copy,extended)
    await symlink(modules,join(root,'node_modules'))
    await check()
    return await runHomeCommand(root,argv,signal,check,{
      testRunner:true,observationOnly:true,timeoutMs:90000,
      serviceFixture:{readOnly:[modules],ports:[],env:{}},
    })
  } finally { await rm(root,{recursive:true,force:true,maxRetries:2}) }
}
