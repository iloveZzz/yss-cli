import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, relative, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { testClauseIds } from '../../../protocol/spec-reader.js'
import { safePath, safeText } from '../worktree/verification-sources.js'
import { mavenBatches, mavenInvocation, readMavenCases } from './home-maven.js'
import { scriptAssertions, type Assertion } from './home-assertions.js'
import { readTrialOutput } from './home-readback.js'
import { postgresEntry, postgresImage, postgresInvocation } from './home-postgres.js'
import { homeCommandAvailable, runHomeCommand, runnerPath } from './home-command.js'
import { discoverHomePlaywright, parseHomePlaywright, type HomePlaywrightPlan } from './home-observations.js'

export type NativePlan = {
  runner:'node'|'vitest'|'maven'|'playwright'|'postgresql'
  postgres?:string
  localServer?:boolean
  expectsCapture?:boolean
  recommended?:boolean
  /** One-based positions from the current catalog. Never authorizes an execution. */
  relatedFiles?:string[]
  /** A single, unambiguous Vitest file for this clause within the shared list. */
  ownPosition?:string
  labels?:string[]
  argv:string[]
  files:string[]
  browser?:HomePlaywrightPlan
}
export type TestObservation = { name:string; path:string; passed:boolean; partial:boolean; reportDigest?:string
  assertions?:Assertion[]; line?:number; service?:boolean; failureLine?:number; errorCode?:string }
const regular = async (path:string) => (await lstat(path).catch(() => undefined))?.isFile() &&
  await realpath(path) === path
const local = async (root:string, file:string) => {
  const actual = await realpath(join(root,'node_modules',file)).catch(() => '')
  return !!actual && !relative(root,actual).startsWith('..') && await regular(actual)
}
export const hasLocalVitest = (root:string) => local(root,'vitest/vitest.mjs')
const fileName = /^[a-zA-Z0-9_][\w./-]+$/
const blocked = /(?:^|[/.-])(?:deploy|publish|production|destructive|migration|release|e2e|smoke|external|remote|performance|stress)(?:[/.-]|$)/i

type Target = {id:string; title:string}
const testFile = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|Test[s]?\.java)$/
export const nativeEntry = (file:string) => testFile.test(file) && fileName.test(file) && !blocked.test(file) && safePath(file)
const references = (text:string) => testClauseIds(text) ?? []

// Only direct, statically named tests can suggest a different clause. A
// variable, alias or mixed suite stays searchable. Never keep source bodies.
function hints(text:string, targets:Target[]) {
  // Do not infer a runnable test from examples in comments, member calls
  // or multiline strings. Ambiguous text remains a discovery hint only.
  const multiline = /\/\*|\\\r?\n|\\\x60/.test(text) || text.includes('`') &&
    text.split('\n').some(line=>line.split('`').length%2===0)
  const names = multiline ? [] : [...text.matchAll(/^[ \t]*(?:it|test)\s*\(\s*(['"\x60])([^\n'"\x60$\\]+)\1\s*,/gm)]
  const explicit = names.length && names.length === (text.match(/\b(?:it|test)\s*\(/g) ?? []).length &&
    !/\b(?:it|test)\s*(?:[.:]|as\b)|=\s*(?:it|test)\b|\b(?:describe|suite)\s*\(/.test(text) &&
    !/\bimport\s+(?!(?:it|test)\b)\w+\s+from\s*['"]node:test['"]/.test(text) &&
    names.every(m=>references(m[2]).length)
  const labels = new Set(explicit ? names.flatMap(m=>references(m[2])) : references(text))
  if (!explicit) for (const {id,title} of targets)
    if (title.length>=4 && text.includes(title)) labels.add(id.toUpperCase())
  return {labels, explicit:!!explicit, direct:new Set(names.flatMap(m=>references(m[2])))}
}

// Select a finite list of test entrypoints, never arbitrary package scripts,
// test filters, URLs or shell text from a model or from a board request.
export async function nativeTestCatalog(root:string, files:string[], targets:Target[]) {
  const plans: NativePlan[] = []
  const entries = files.filter(nativeEntry).sort()
  const node:string[] = [], vitest:string[] = []
  const localServers = new Set<string>()
  const captures = new Set<string>()
  const related = new Map<string,ReturnType<typeof hints>>()
  const java = new Map<string,string[]>()
  const hasVitest = await hasLocalVitest(root)
  const hasMaven = await regular(join(root,'mvnw')) && await regular(join(root,'pom.xml'))
  for (const f of entries) {
    if (!testFile.test(f)) continue
    const path = join(root,f)
    if (!await regular(path) || (await lstat(path)).size>1024*1024) continue
    if (f.endsWith('.java')) {
      const mod = /^(?:(.+)\/)?src\/test\/java\//.exec(f)
      if (!hasMaven || !mod) continue
      const key = mod[1] || ''
      if (key && !await regular(join(root,key,'pom.xml'))) continue
      const group = java.get(key) ?? []
      group.push(f)
      java.set(key,group)
    } else {
      const body = await readFile(path,'utf8')
      related.set(f,hints(body,targets))
      if (/\bglobalThis\.yssEvidence\??\.(?:observe|record|shot)\s*\(/.test(body)) captures.add(f)
      if (/\.listen\(\s*0\s*,\s*['"](?:127\.0\.0\.1|localhost)['"]|host:\s*['"](?:127\.0\.0\.1|localhost)['"],\s*port:\s*0\b/.test(body))
        localServers.add(f)
      if (/['"]node:test['"]/.test(body) || (/\.[cm]?js$/.test(f) &&
          /['"]node:assert(?:\/strict)?['"]/.test(body) && !/['"]vitest['"]/.test(body))) node.push(f)
      else if (hasVitest && !/['"](?:@playwright\/test|playwright|puppeteer)['"]/.test(body)) vitest.push(f)
    }
  }
  // Each observation belongs to a single test, never to an entire Vitest shard.
  for (const [list,runner,size] of [[node,'node',1],[vitest.filter(f=>!captures.has(f)),'vitest',24],
    [vitest.filter(f=>captures.has(f)),'vitest',1]] as const) {
    for (let n=0;n<list.length;n+=size) {
      const batch = list.slice(n,n+size)
      const command = runner==='node' ? ['node','--test','--test-reporter=tap'] :
        ['node','node_modules/vitest/vitest.mjs','run','--maxWorkers=3','--reporter=tap']
      plans.push({runner,files:batch,argv:[...command,...batch],localServer:batch.some(f=>localServers.has(f))})
    }
  }
  for (const [module,list] of java) {
    const pg=await postgresEntry(root,module)
    const db:string[]=[], other:string[]=[]
    for (const file of list) {
      const body=await readFile(join(root,file),'utf8')
      related.set(file,hints(body,targets))
      if (/\bRANDOM_PORT\b|\bInetSocketAddress\(\s*"(?:127\.0\.0\.1|localhost)"\s*,\s*0\s*\)/.test(body))
        localServers.add(file)
      const postgres=pg && /\bSCRM_TEST_PG_ENABLED\b/.test(body)
      if (postgres) db.push(file)
      else other.push(file)
    }
    if (pg) for (const plan of mavenBatches(module,db)) plans.push({...plan,runner:'postgresql',postgres:pg})
    for (const plan of mavenBatches(module,other))
      plans.push({...plan,localServer:plan.files.some(file=>localServers.has(file))})
  }
  for (const browser of await discoverHomePlaywright(root,files))
    plans.push({runner:'playwright',argv:browser.argv,files:[browser.path],browser})
  // A skipped file, missing runtime or a bounded browser scan is inconclusive.
  const browserConfig = files.some(f=>/(^|\/)playwright\.config\./.test(f))
  const tests = files.filter(f=>testFile.test(f))
  const empty = !plans.length && !tests.length && !browserConfig
  // Only a complete inventory of directly named scripts can rule out a
  // second entry point. A skipped file or an unknown suite keeps discovery open.
  const numbered = !!tests.length && !browserConfig && tests.length===node.length+vitest.length &&
    plans.every(p=>p.runner==='node' || p.runner==='vitest') && tests.every(f=>related.get(f)?.explicit)
  return {empty, numbered, forClause(id?:string, together:string[]=[]):NativePlan[] {
    const selected = new Set([id, ...together].map(c=>c?.toUpperCase()))
    return plans.map(plan=>{
      const hints = plan.files.map(f=>related.get(f))
      const labels = hints.length && hints.every(h=>h?.explicit) ? [...new Set(hints.flatMap(h=>[...h!.labels]))] : undefined
      const match = id && hints.some(h=>h?.labels.has(id.toUpperCase()))
      // A shard is a transport limit, not the scope of every automatic
      // retest. Never narrow on a comment or a prose match alone. Keep all
      // potential matches for the live cohort and the full manual selector.
      const script = plan.runner==='vitest' && plan.files.length > 1 && !plan.localServer &&
        [...selected].every(c=>!c || !hints.some(h=>h?.labels.has(c)) || hints.some(h=>h?.direct.has(c)))
      const relatedFiles = match && (plan.runner==='maven' || plan.runner==='postgresql' || script)
        ? hints.flatMap((hint,i)=>hint && [...hint.labels].some(c=>selected.has(c)) ? [String(i+1)] : []) : undefined
      const own = script && labels && id && relatedFiles?.filter(n=>hints[Number(n)-1]?.direct.has(id.toUpperCase()))
      const ownPosition = own && own.length===1 ? own[0] : undefined
      return {...plan, labels, relatedFiles, ownPosition, expectsCapture:plan.files.some(f=>captures.has(f)) || undefined,
        recommended:match ? true : id && labels ? false : undefined}
    })
  }}
}

export async function discoverNativeTests(root:string, files:string[], target?:Target) {
  return (await nativeTestCatalog(root,files,target ? [target] : [])).forClause(target?.id)
}

// Ephemeral context for this live review only. Source text never enters the
// persisted trial, a board snapshot or a shared task.
export async function assertionContext(root:string, sample:TestObservation, files:string[]=[]) {
  const path=join(root,sample.path)
  if (!sample.assertions?.length || !safePath(sample.path) || !await regular(path) || (await lstat(path)).size>1024*1024) return
  const source=await readFile(path,'utf8')
  if (!safeText(source)) return
  const lines=source.split('\n')
  const assertions=sample.assertions.slice(0,16)
  if (assertions.some(a=>sha256(JSON.stringify([sample.path,a.line,lines[a.line-1]])).slice(0,16)!==a.id)) return
  const numbers=new Set(assertions.flatMap(a=>[a.line-2,a.line-1,a.line]))
  const full=Buffer.byteLength(source)<=6500
  const code=lines.flatMap((line,i)=>line.trim() && (full || numbers.has(i+1)) ? [(i+1)+' '+line.trim()] : []).join('\n')
  if (Buffer.byteLength(code)>7600 || !safeText(code)) return
  // A short browser test often delegates its observations to a local helper.
  // Read only direct sibling imports in the authorized snapshot, never follow
  // imports recursively or include environment, session or launch scripts.
  const helpers:{file:string;code:string}[]=[]
  if (full && files.length) {
    const imports=source.matchAll(/^import\s+\{[^}\n]+\}\s+from\s+['"]\.\/([\w-]+\.[cm]?[jt]s)['"]/gm)
    let budget=6200
    for (const [,file] of Array.from(imports).slice(0,4)) {
      const rel=join(dirname(sample.path),file)
      const path=join(root,rel)
      if (!safePath(rel) || !files.includes(rel) || !await regular(path) || (await lstat(path)).size>budget) continue
      const body=await readFile(path,'utf8')
      if (!safeText(body) || /(?:['"](?:\/|https?:)|\b(?:grant|session|token|password|cookie|authorization|secret|launch|startServer)\b)/i.test(body)) continue
      helpers.push({file,code:body.trim()})
      budget-=Buffer.byteLength(body)
    }
  }
  return {code,full,helpers:helpers.length?helpers:undefined}
}

// Use positions in this exact server-generated plan. Vitest file selection
// is internal to automatic preparation. No caller-supplied path is used.
export function selectTestFiles(plan:NativePlan, positions:string[], automatic = false): NativePlan | undefined {
  if (!positions.length) return plan
  const script = automatic && plan.runner==='vitest' && !plan.expectsCapture && !plan.localServer
  if ((!script && plan.runner!=='maven' && plan.runner!=='postgresql') || positions.length>plan.files.length ||
      positions.some(n=>!/^([1-9]|[1-5]\d|60)$/.test(n))) return
  const picks = new Set(positions.map(Number))
  const files = plan.files.filter((_,i)=>picks.has(i+1))
  if (files.length!==positions.length) return
  if (script) {
    const prefix = plan.argv.length - plan.files.length
    if (prefix <= 0 || plan.files.some((file, i)=>file !== plan.argv[prefix + i])) return
    return { ...plan, argv:[...plan.argv.slice(0,prefix), ...files], files }
  }
  const moduleIndex = plan.argv.indexOf('-pl')
  const [batch] = mavenBatches(moduleIndex<0 ? '' : plan.argv[moduleIndex+1], files)
  if (!batch || batch.files.length!==files.length) return
  return { ...plan, argv:batch.argv, files }
}

export async function readCases(root:string, plan:NativePlan, output:string) {
  const rows:TestObservation[] = []
  let skipped=0
  const partial = new Set<string>()
  const sources = new Map<string,string>()
  const simulated = /\b(mock\w*|spyOn|stub\w*|fake\w*|jsdom|happy-dom|msw|nock|simulate\w*)\b|\.route\s*\(/i
  let simulatedEnvironment = false
  if (plan.runner==='vitest') {
    for (const name of ['vitest.config.ts','vitest.config.js','vitest.config.mts','vite.config.ts','vite.config.js']) {
      const config = join(root,name)
      if (await regular(config) && (await lstat(config)).size<1024*1024 &&
          /environment\s*:\s*['"](?:jsdom|happy-dom)['"]/.test(await readFile(config,'utf8'))) simulatedEnvironment=true
    }
  }
  for (const file of plan.files) {
    if (!await regular(join(root,file))) return
    const text = await readFile(join(root,file),'utf8')
    sources.set(file,text)
    if (simulated.test(text) || /\b(?:createServer|createHttpServer)\s*\(/.test(text) ||
        (simulatedEnvironment && !/@vitest-environment\s+node\b/.test(text)) ||
        !/\b(?:assert\b|expect\s*\()/.test(text)) partial.add(file)
  }
  let file = plan.files.length===1 ? plan.files[0] : ''
  const lines = stripVTControlCharacters(output).split(/\r?\n/)
  const totals = lines.filter(s=>/^1\.\.[1-9]\d*\s*$/.test(s))
  if (lines.filter(s=>s==='TAP version 13').length!==1 || totals.length!==1 ||
      lines.filter(s=>/^(?:not )?ok \d+ - /.test(s)).length!==Number(totals[0].slice(3))) return
  for (const [index,line] of lines.entries()) {
    const match = /^\s*(not ok|ok) \d+ - (.+)$/.exec(line)
    if (!match) continue
    if (/\s#\s*(?:SKIP|TODO)\b/i.test(line)) { skipped++; continue }
    const name = match[2].split(' # time=')[0].trim()
    if (plan.runner==='vitest' && line.trimEnd().endsWith('{')) {
      if (!line.startsWith(' ')) file = plan.files.includes(name) ? name : ''
      continue
    }
    if (!name || name.length>300 || !safeText(name)) continue
    const passed = match[1]==='ok'
    // A loader error, timeout, missing dependency or unavailable service
    // must never turn into permission to edit an implementation.
    const trace=passed ? '' : lines.slice(index+1,index+64).join('\n').split(/\n\s*(?:not )?ok \d+ - /)[0]
    const frame=file && /ERR_ASSERTION|AssertionError|AssertionFailedError/.test(trace)
      ? trace.split('\n').find(s=>s.includes(pathToFileURL(join(root,file)).href+':') && /:\d+:\d+\)?\s*$/.test(s)) : undefined
    const failureLine=frame ? Number(/:(\d+):\d+\)?\s*$/.exec(frame)?.[1]) || undefined : undefined
    const assertions = scriptAssertions(file,sources.get(file) ?? '',name)
      .filter(a=>passed || a.line===failureLine)
    rows.push({name,path:file || 'node:test',passed,assertions,failureLine,partial:!assertions.length || !file || partial.has(file) ||
      !sources.get(file)?.includes(name) ||
      /\b(mock\w*|stub\w*|fake\w*)\b|模拟|桩数据/i.test(name)})
  }
  return {cases:rows,skipped}
}

// Reading executable metadata is side-effect free. A runtime upgrade in
// place or a new package-manager installation invalidates the old observation.
async function runtimeInput(name:string, dirs:string[]) {
  for (const dir of dirs) {
    const path=await realpath(join(dir,name)).catch(()=>undefined)
    if (!path) continue
    const file=await lstat(path).catch(()=>undefined)
    if (!file?.isFile()) continue
    const release=name==='java' ? await readFile(join(dirname(path),'../release'),'utf8').catch(()=>undefined) : undefined
    return [path,file.size,file.ino,file.mtimeMs,release && sha256(release)]
  }
}

export async function nativeEnvironment(root:string, plan:NativePlan, signal:AbortSignal,
  check:()=>Promise<void>, mode:'required'|'off', peers:string[]) {
  const standalone=mode==='off' && homeCommandAvailable('required') && plan.runner!=='playwright'
  const image=plan.postgres && mode==='off' ? await postgresImage(root,signal,check) : undefined
  const dirs=runnerPath(mode==='required')
  const jdk=mode==='off' && process.env.JAVA_HOME
  const tools=plan.runner==='maven' || plan.postgres
    ? [runtimeInput('java',jdk ? [join(jdk,'bin')] : dirs),
      ...(plan.postgres ? [runtimeInput('python3',dirs),runtimeInput('docker',dirs)] : [])]
    : [runtimeInput('node',dirs),runtimeInput('node_modules/.modules.yaml',[root])]
  const stamp=sha256(JSON.stringify([process.platform,process.arch,process.versions.node,process.execPath,await Promise.all(tools),
    process.env.JAVA_HOME,process.env.MAVEN_USER_HOME,process.env.PATH,mode,standalone,image,plan.localServer]))
  return {stamp,image,excludeRoots:standalone?peers:undefined}
}
export async function observeNativeTest(root:string, plan:NativePlan, signal:AbortSignal, check:()=>Promise<void>,
  sandboxMode:'required'|'off'='off', environment?:Awaited<ReturnType<typeof nativeEnvironment>>, images?:Map<string,Buffer>,
  onStarted?:()=>void) {
  const start = new Date().toISOString()
  const maven = plan.runner === 'maven' || plan.postgres ? mavenInvocation(plan.argv) : undefined
  if (plan.postgres && (sandboxMode!=='off' || !environment?.image))
    return { runner:plan.runner,start,code:null,digest:sha256('postgres-unavailable'),cases:[] as TestObservation[],
      issue:'未检测到可用的本机 PostgreSQL 测试镜像或运行权限，未连接共享数据库。' }
  const argv=plan.postgres ? postgresInvocation(plan.postgres,environment!.image!,maven!.argv) : maven?.argv ?? plan.argv
  let readback:ReturnType<typeof readTrialOutput>
  const result = await runHomeCommand(root,argv,signal,check,{testRunner:true,timeoutMs:480000,sandboxMode,onStarted,
    collect:images && !maven ? dir=>{readback=readTrialOutput(dir,images)} : undefined,
    cleanup:!!plan.postgres,loopback:!!plan.postgres || plan.localServer,excludeRoots:environment?.excludeRoots})
  signal.throwIfAborted()
  await check()
  const detail = {runner:plan.runner, start, code:result.code, digest:sha256(result.output), skipped:0}
  if (result.truncated || result.signal || result.reason || result.code===null)
    return {...detail, cases:[], issue:result.reason || '运行中断或报告截断，未采信。'}
  let cases: TestObservation[]
  if (maven) {
    const report = await readMavenCases(root,plan.files,maven.suffix,start,result.output,result.code)
    if (plan.postgres && (!result.output.includes('使用全新隔离 PostgreSQL 18，loopback 端口 ') ||
        !result.output.includes('已清理本次 PostgreSQL 容器及匿名卷')))
      return {...detail,cases:[] as TestObservation[],issue:'PostgreSQL 测试启动或清理未确认，未采信。'}
    // A repeated rejection can be a common fixture prerequisite. Keep the
    // measurements but require a targeted case before treating it as a defect.
    const codes=new Map<string,number>()
    for (const c of report.cases) if (c.errorCode) codes.set(c.errorCode,(codes.get(c.errorCode) ?? 0)+1)
    cases = report.cases.map(c=>({...c,service:!!plan.postgres && !c.partial && c.service,
      partial:c.partial || (codes.get(c.errorCode ?? '') ?? 0)>1}))
    detail.skipped=report.skipped
    detail.digest = report.digest
    signal.throwIfAborted()
    await check()
  } else if (plan.browser) {
    const report = parseHomePlaywright(plan.browser,result)
    detail.skipped=report.skipped
    const text = await readFile(join(root,plan.browser.path),'utf8')
    cases = report.cases.filter(c => safeText(c.name) && safePath(c.path)).map(c=>{
      const assertions=scriptAssertions(c.path,text,c.name)
      return {name:c.name,path:c.path,passed:c.passed,partial:report.partial || !assertions.length,assertions,line:c.line}
    })
  } else {
    const report=await readCases(root,plan,result.output)
    cases=report?.cases ?? []
    detail.skipped=report?.skipped ?? 0
  }
  if (cases.length>5000) throw new WorkbenchError('CONFLICT','测试输出超出单次采集范围。',409)
  const issue = !cases.length ? (detail.skipped ? '本次跳过 '+detail.skipped+' 个用例，无可采信的实测。' : '未取得有效用例结果。') :
    result.code!==0 && !cases.some(c => !c.passed) ? '执行进程异常，不能认定为产品失败。' :
    result.code===0 && (readback===null || plan.expectsCapture && !readback ||
      readback && (detail.skipped || cases.length!==1 || cases[0].partial))
      ? '本次读回或截图不完整，或无法对应唯一的实测用例。' : ''
  // One file can contain many tests. Never distribute one observation among unrelated cases.
  return {...detail,cases,issue,readback:!issue && !detail.skipped && cases.length===1 && !cases[0].partial ? readback ?? undefined : undefined}
}
