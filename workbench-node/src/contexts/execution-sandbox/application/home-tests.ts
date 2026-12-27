import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, relative, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { safePath, safeText } from '../worktree/verification-sources.js'
import { mavenBatches, mavenInvocation, readMavenCases } from './home-maven.js'
import { scriptAssertions, type Assertion } from './home-assertions.js'
import { postgresEntry, postgresImage, postgresInvocation } from './home-postgres.js'
import { homeCommandAvailable, runHomeCommand, runnerPath } from './home-command.js'
import { discoverHomePlaywright, parseHomePlaywright, type HomePlaywrightPlan } from './home-observations.js'

export type NativePlan = {
  runner:'node'|'vitest'|'maven'|'playwright'|'postgresql'
  postgres?:string
  localServer?:boolean
  recommended?:boolean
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
const fileName = /^[a-zA-Z0-9_][\w./-]+$/
const blocked = /(?:^|[/.-])(?:deploy|publish|production|destructive|migration|release|e2e|smoke|external|remote|performance|stress)(?:[/.-]|$)/i

// Select a finite list of test entrypoints, never arbitrary package scripts,
// test filters, URLs or shell text from a model or from a board request.
export async function discoverNativeTests(root:string, files:string[], target?:{id:string;title:string}) {
  const plans: NativePlan[] = []
  const entries = files.filter(f => fileName.test(f) && !blocked.test(f) && safePath(f)).sort()
  const node:string[] = [], vitest:string[] = []
  const localServers = new Set<string>()
  const related = new Set<string>()
  // Names can suggest a plan. They never determine the result of a check.
  function recommend(path:string, text:string) {
    if (!target) return
    const refs=text.toUpperCase().match(/\bAC-[A-Z0-9]+(?:-[A-Z0-9]+)*/g)
    if (refs?.includes(target.id.toUpperCase()) || (target.title.length>=4 && text.includes(target.title)))
      related.add(path)
  }
  const java = new Map<string,string[]>()
  const hasVitest = await local(root,'vitest/vitest.mjs')
  const hasMaven = await regular(join(root,'mvnw')) && await regular(join(root,'pom.xml'))
  for (const f of entries) {
    if (!/(?:\.(?:test|spec)\.[cm]?[jt]sx?|Test[s]?\.java)$/.test(f)) continue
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
      recommend(f,body)
      if (/\.listen\(\s*0\s*,\s*['"](?:127\.0\.0\.1|localhost)['"]|host:\s*['"](?:127\.0\.0\.1|localhost)['"],\s*port:\s*0\b/.test(body))
        localServers.add(f)
      if (/['"]node:test['"]/.test(body) || (/\.[cm]?js$/.test(f) &&
          /['"]node:assert(?:\/strict)?['"]/.test(body) && !/['"]vitest['"]/.test(body))) node.push(f)
      else if (hasVitest && !/['"](?:@playwright\/test|playwright|puppeteer)['"]/.test(body)) vitest.push(f)
    }
  }
  for (const [list,runner] of [[node,'node'],[vitest,'vitest']] as const) {
    const size = runner==='node' ? 1 : 24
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
      recommend(file,body)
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
  for (const plan of plans) if (plan.files.some(file=>related.has(file))) plan.recommended=true
  for (const browser of await discoverHomePlaywright(root,files))
    plans.push({runner:'playwright',argv:browser.argv,files:[browser.path],browser})
  return plans
}

// Only the positions of classes in this exact server-generated plan may
// narrow it. No additional Maven argument or model-provided path is used.
export function selectTestClasses(plan:NativePlan, positions:string[]): NativePlan | undefined {
  if (!positions.length) return plan
  if ((plan.runner!=='maven' && plan.runner!=='postgresql') || positions.length>plan.files.length ||
      positions.some(n=>!/^([1-9]|[1-5]\d|60)$/.test(n))) return
  const picks = new Set(positions.map(Number))
  const files = plan.files.filter((_,i)=>picks.has(i+1))
  if (files.length!==positions.length) return
  const moduleIndex = plan.argv.indexOf('-pl')
  const [batch] = mavenBatches(moduleIndex<0 ? '' : plan.argv[moduleIndex+1], files)
  if (!batch || batch.files.length!==files.length) return
  return { ...plan, argv:batch.argv, files }
}

async function readCases(root:string, plan:NativePlan, output:string) {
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
  sandboxMode:'required'|'off'='off', environment?:Awaited<ReturnType<typeof nativeEnvironment>>) {
  const start = new Date().toISOString()
  const maven = plan.runner === 'maven' || plan.postgres ? mavenInvocation(plan.argv) : undefined
  if (plan.postgres && (sandboxMode!=='off' || !environment?.image))
    return { runner:plan.runner,start,code:null,digest:sha256('postgres-unavailable'),cases:[] as TestObservation[],
      issue:'未检测到可用的本机 PostgreSQL 测试镜像或运行权限，未连接共享数据库。' }
  const argv=plan.postgres ? postgresInvocation(plan.postgres,environment!.image!,maven!.argv) : maven?.argv ?? plan.argv
  const result = await runHomeCommand(root,argv,signal,check,{testRunner:true,timeoutMs:480000,sandboxMode,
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
    result.code!==0 && !cases.some(c => !c.passed) ? '执行进程异常，不能认定为产品失败。' : ''
  return {...detail,cases,issue}
}
