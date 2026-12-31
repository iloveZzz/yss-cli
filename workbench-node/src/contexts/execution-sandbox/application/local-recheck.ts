import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { sha256 } from '../../../protocol.js'
import { runGenerated } from './generated-run.js'
import type { LocalFinding, ScriptSelection } from './local-recheck-types.js'
import { runExamples } from './scenario-examples.js'
import { scenarioCatalog } from './scenario-catalog.js'
import { scriptCases } from './scenario-script.js'
import { currentTree, safePath, safeText } from '../worktree/verification-sources.js'
import { homeCommandAvailable, runHomeCommand } from './home-command.js'
import { nativeTestCatalog, readCases } from './home-tests.js'

const digest = (data: unknown) => sha256(JSON.stringify(data))
const testEntry = /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/
// Files hidden by the observer sandbox cannot be execution inputs. Do not
// open or hash user-specific tool settings even when Git lists them as new.
const visible = (file:string) =>
  !/(?:^|\/)\.(?:git|yss|ssh|gnupg|aws|config|grok|claude|cursor)(?:\/|$)|(?:^|\/)\.env(?:[./]|$)|\.(?:pem|key|p12|pfx)$|(?:^|\/)\.(?:npmrc|netrc|mcp\.json|gitmodules)$/.test(file)

// A historical manifest often describes only the files its author changed.
// Bind a NEW run to the entire checkout (index, working tree, untracked files,
// lockfiles and test installation), never to an inferred list of imports.
export async function recheckSnapshot(root: string, head: string) {
  const tree = await currentTree(root, head, visible)
  const files = new Set(tree.files)
  const modules = join(root,'node_modules')
  const installed = await lstat(modules).catch(() => undefined)
  if (installed && (!installed.isDirectory() || await realpath(modules) !== modules)) throw new Error('依赖目录无法核对')
  const runtime = await Promise.all(['.modules.yaml','.pnpm/lock.yaml','vitest/package.json'].map(async name => {
    const file = join(modules, name)
    const actual = await realpath(file).catch(() => undefined)
    if (!actual) return
    const info = await lstat(actual)
    if (!actual.startsWith(modules + '/') || !info.isFile() || info.size > 8 * 1024 * 1024) throw new Error('依赖清单无法核对')
    return sha256(await readFile(actual))
  }))
  const version=(source:string)=>digest([source,runtime,process.versions.node,process.arch])
  const stamp=version(tree.snapshot)
  const inputs=(used:(file:string)=>boolean)=>version(tree.inputs(file=>used(file) ||
    /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.yaml|yarn\.lock|bun\.lockb?)$/.test(file)))
  return { stamp, inputs, count: files.size, files, catalog:await scenarioCatalog(root,stamp,files),
    changes: (status:string[]) => status.filter(s => visible(s.slice(3))).length }
}

const blocked = (detail: string): LocalFinding => ({ state: 'blocked', cases: [], detail })

// The top-level TAP plan for Vitest often says "1" (one file). A missing
// nested test or an interrupted suite must not look like a complete file.
export function completeVitest(output:string) {
  const stack = [{expected:0,seen:0}]
  for (const line of output.split(/\r?\n/)) {
    const group = stack[stack.length-1]
    const plan = /^\s*1\.\.(\d+)\s*$/.exec(line)
    const test = /^\s*ok (\d+) - .+ # time=[\d.]+ms( \{)?\s*$/.exec(line)
    if (plan) {
      if (group.expected || !Number(plan[1])) return false
      group.expected=Number(plan[1])
    } else if (test) {
      if (!group.expected || ++group.seen!==Number(test[1]) || group.seen>group.expected) return false
      if (test[2]) stack.push({expected:0,seen:0})
    } else if (line.trim()==='}') {
      if (stack.length===1 || !group.expected || group.expected!==group.seen) return false
      stack.pop()
    }
  }
  return stack.length===1 && stack[0].expected>0 && stack[0].expected===stack[0].seen
}

// No script, command, regular expression or path comes from the UI. Use
// complete named test files, once per project, with the original worktree
// mounted read-only. Report only a local observation, even for a live-looking
// test name. A service AC always needs an independent service reading.
export async function localRecheck(root: string, files: Set<string>, inputs: string[], selections:ScriptSelection[],
  signal: AbortSignal, check: () => Promise<void>):Promise<Map<string,LocalFinding>> {
  if (selections.some(s=>s.program) && homeCommandAvailable('required')) {
    const generated=await runGenerated({root,files},selections,signal,check)
    const others=selections.filter(s=>!s.program)
    if (others.length) for (const [id,result] of await localRecheck(root,files,inputs,others,signal,check))
      generated.set(id,result)
    return generated
  }
  const ids=selections.map(s=>s.id)
  const found = new Map<string, LocalFinding>()
  const stop = (detail:string) => new Map(ids.map(id => [id,blocked(detail)]))
  if (!homeCommandAvailable('required')) return stop('本机暂不支持隔离运行，未执行工程命令。')
  const entries = [...new Set(inputs.filter(name => testEntry.test(name) && safePath(name) && files.has(name)))].sort()
  if (!entries.length) return stop('本次材料里没有可独立运行的本地用例。')
  const expected=new Map(selections.map(s=>[s.id,new Set(s.cases?.map(c=>c.file))]))
  const receipts = new Map<string,string[]>()
  for (const file of entries) {
    // A file that cannot be run must not discard a different file's
    // observation or allow a partially covered condition to pass.
    const dependent=selections.filter(s=>!s.cases || expected.get(s.id)?.has(file))
    if (!dependent.length) continue
    const unavailable=(message:string)=>{
      for (const {id} of dependent) if (found.get(id)?.state!=='failed') found.set(id,blocked(message))
    }
    const [plan] = (await nativeTestCatalog(root,[file],[])).forClause()
    if (!plan || plan.files.length !== 1 || plan.files[0] !== file || plan.localServer || plan.expectsCapture ||
        (plan.runner !== 'vitest' && plan.runner !== 'node')) {
      unavailable('本机缺少对应的测试运行环境，工作台会保留本次范围。')
      continue
    }
    const source = await readFile(join(root,file),'utf8')
    const actual=scriptCases(file,source)
    const selected=dependent.flatMap(({id,cases})=>{
      const wanted=cases?.filter(c=>c.file===file) ?? actual.filter(c=>c.labels.includes(id.toUpperCase()))
      return wanted.length ? [{id,wanted}] : []
    })
    if (!selected.length) continue
    if (/\b(?:it|test|describe|suite)\s*\.\s*(?:only|skip|todo|fails)\b/.test(source))
      { unavailable('用例中有筛选或跳过项，未计为完整复验。'); continue }
    const argv = plan.runner === 'vitest'
      ? ['node','node_modules/vitest/vitest.mjs','run','--maxWorkers=1','--no-cache','--configLoader=runner','--reporter=tap',file]
      : plan.argv
    const examples=selected.flatMap(s=>s.wanted.filter(c=>c.example))
    const result = examples.length
      ? await runExamples({root,files},file,examples,argv,signal,check).catch(()=>undefined)
      : await runHomeCommand(root,argv,signal,check,{ testRunner:true, observationOnly:true, timeoutMs:90_000 })
    signal.throwIfAborted()
    await check()
    if (!result) { unavailable('未能在隔离副本里完整运行规格样例，已保留原记录。'); continue }
    if (result.truncated || result.signal || result.code === null || result.reason)
      { unavailable('本机执行中断或输出不完整，已保留原记录。'); continue }
    const output = stripVTControlCharacters(result.output)
    const report = await readCases(root,plan,output)
    const failed = report?.cases.filter(row => !row.passed) ?? []
    if (!report?.cases.length || report.skipped || /^# (?:todo|skipped|cancelled) [1-9]\d*$/im.test(output) ||
        (plan.runner==='vitest' && result.code===0 && !completeVitest(output)) ||
        report.cases.length > 1000 || (result.code !== 0 && !failed.length))
      { unavailable('本机没有收到完整的测试结果，未将环境问题记为功能失败。'); continue }
    for (const {id,wanted} of selected) {
      const matches=report.cases.filter(row=>row.path===file && wanted.some(c=>c.name===row.name))
      // Reconcile every materialized row, including expanded parameter tables.
      // A passing sibling must not mask a missing or skipped observation.
      if (!wanted.every(c=>c.assertions.length && (c.example || actual.some(a=>a.name===c.name && digest(a)===digest(c))) &&
          matches.filter(row=>row.name===c.name).length===1)) {
        found.set(id,blocked('部分用例或断言与当前场景不一致，已保留本轮记录。'))
        continue
      }
      expected.get(id)?.delete(file)
      const rejected = matches.filter(row => !row.passed)
      const read = matches.filter(row => safeText(row.name))
      const prev = found.get(id)
      const records = receipts.get(id) ?? []
      records.push(digest([file,argv,result.code,sha256(output),wanted.map(c=>[c.assertions,c.example])]))
      receipts.set(id, records)
      if (rejected.length) {
        found.set(id,{state:'failed',detail:'相关用例未通过，暂不计入可确认结果。',
          cases:rejected.map(r=>r.name).filter(safeText).slice(0,12),digest:digest(records)})
      } else if (prev?.state === 'failed' || prev?.state === 'blocked') continue
      else if (result.code !== 0 || failed.length)
        found.set(id,blocked('同一次执行还有用例未通过，已保留现场。'))
      else if (read.length) {
        const cases = [...prev?.cases ?? [], ...read.map(c=>c.name)]
        found.set(id,{state:'tested',detail:wanted.some(c=>c.example)?'已将规格样例代入工程测试并核实断言。':'本机已运行对应的交互用例。', cases:cases.slice(0,12),digest:digest(records)})
      }
    }
  }
  for (const id of ids)
    if (!found.has(id) || found.get(id)?.state==='tested' && expected.get(id)?.size)
      found.set(id,blocked('没有找到能对应本条的完整断言，不能据此判断结果。'))
  return found
}
