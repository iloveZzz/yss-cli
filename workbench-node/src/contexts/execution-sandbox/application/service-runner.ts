import { execFile } from 'node:child_process'
import { checkout, frontend, backend, type Source } from './scenario-copy.js'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { sha256 } from '../../../protocol.js'
import { type ServiceReading } from '../../../protocol/board-progress.js'
import { cleanServiceDatabases, isolatedDatabase } from './service-database.js'
import { type ServicePhase, type ServiceProfile, ServiceProblem } from './service-profile.js'
import { captureService, reserveLoopbackPort } from './service-readback.js'
import { prepareJourney } from './journey-fixture.js'
import { journeyReadings, finishRetry } from './journey-reading.js'
import type { JourneyService } from './scenario-journey.js'
import { exerciseGenerated } from './generated-service.js'
import type { GeneratedService } from './generated-program.js'
import { exerciseNative } from './service-native.js'
import { offlineSettings, startMaven } from './service-maven.js'
import type { NativeService } from './scenario-service.js'
import { completeVitest } from './local-recheck.js'
import { homeCommandAvailable, runHomeCommand } from './home-command.js'

type Inputs = {
  directory:string; profile:ServiceProfile|JourneyService; web:Source; api:Source; signal:AbortSignal
  check:()=>Promise<void>; phase:(stage:ServicePhase)=>void
}
const run=promisify(execFile)
export async function runtimes(web?:Source) {
  const java=(await run('/usr/libexec/java_home',['-v','25'],{timeout:8000,env:{PATH:'/usr/bin:/bin'}})
    .catch(()=>({stdout:''}))).stdout.trim()
  if (!java.startsWith('/Library/Java/JavaVirtualMachines/') || !/JAVA_VERSION="25[."]/.test(
    await readFile(join(java,'release'),'utf8').catch(()=>''))) throw new ServiceProblem('本机暂缺适用的 Java 25 环境。')
  const modules=web?join(web.root,'node_modules'):''
  const repo=join(homedir(),'.m2','repository')
  const wrapper=join(homedir(),'.m2','wrapper','dists')
  for (const path of [modules,repo,wrapper].filter(Boolean))
    if (await realpath(path).catch(()=>'')!==path) throw new ServiceProblem('本机离线依赖暂不可用。')
  return {modules,repo,wrapper,java}
}

async function fixture(root:string, input:Inputs, paths:Awaited<ReturnType<typeof runtimes>>) {
  const {profile,signal}=input
  const ui=join(root,'ui'), api=join(root,'api')
  await checkout(input.api,api,backend,signal)
  await checkout(input.web,ui,frontend,signal)
  const journey=profile.kind==='journey'
  await offlineSettings(api,paths,journey?undefined:profile.repositories)
  let interaction:string
  if (journey) interaction=await prepareJourney(api,ui,profile)
  else {
    const folder=join(api,profile.module,'src','test','java',...profile.namespace)
    await mkdir(folder,{recursive:true,mode:0o700})
    await writeFile(join(folder,'ServiceFixtureTest.java'),profile.serverSource,{mode:0o600,flag:'wx'})
    interaction=profile.webSource
  }
  await mkdir(join(ui,'tests'),{recursive:true,mode:0o700})
  await writeFile(join(ui,'tests','yss-interaction.test.ts'),interaction,{mode:0o600,flag:'wx'})
  await symlink(paths.modules,join(ui,'node_modules'))
  return {api,ui}
}

async function exercise(input:Inputs, paths:Awaited<ReturnType<typeof runtimes>>, dirs:{api:string;ui:string},
  port:number, database:number, settings:Record<string,string>) {
  const {profile,signal,check,phase}=input
  phase('server')
  const {api,ui}=dirs
  const channel=await mkdtemp(join(api,'probe-'))
  const controller=new AbortController()
  const abort=AbortSignal.any([signal,controller.signal])
  let done=false
  const report='本机服务未能完成启动或运行，工作台会自动重试。'
  const journey=profile.kind==='journey'
  const test=journey?profile.api.className+'#yssObserveJourney':'ServiceFixtureTest#serve'
  const expected=journey?profile.api.className:profile.namespace.join('.')+'.ServiceFixtureTest'
  const monitor=journey?journeyReadings(profile.input):profile
  const server=startMaven({api,paths,channel,env:settings,port,database,signal:abort,check},
    journey?profile.api.module:profile.module,test).catch(()=>undefined).finally(()=>{done=true})
  try {
    for (;;) {
      signal.throwIfAborted()
      if (done) throw new ServiceProblem(report)
      if ((await readFile(join(channel,'ready'),'utf8').catch(()=>''))===String(port)) break
      await delay(250,undefined,{signal})
    }
    await check()
    phase('interaction')
    const observation=await captureService(monitor,port,signal,async (listen,nonce)=>{
      const file='tests/yss-interaction.test.ts'
      const result=await runHomeCommand(ui,['node','node_modules/vitest/vitest.mjs','run','--maxWorkers=1',
        '--no-cache','--configLoader=runner','--reporter=tap',file],abort,check,{
        testRunner:true,timeoutMs:70000,serviceFixture:{
          readOnly:[paths.modules,join(channel,'identity')],ports:[listen],
          env:{YSS_TEST_HTTP:String(listen),YSS_TEST_NONCE:nonce,YSS_TEST_IDENTITY:join(channel,'identity')},
        },
      })
      if (result.reason || result.truncated || result.signal || result.code===null)
        throw new ServiceProblem('页面验证没有执行完整，工作台会自动重试。')
      if (result.code===0 && (!completeVitest(result.output) ||
          !/^ok 1 - tests\/yss-interaction\.test\.ts # time=/m.test(result.output) ||
          !/^\s+ok 1 - [^\n]+ # time=/m.test(result.output) ||
          journey && !/^\s+ok 1 - Workstation live interaction # time=/m.test(result.output) || /^\s*not ok |# (?:SKIP|TODO)\b/im.test(result.output)))
        throw new ServiceProblem('页面验证未完整执行，已保留待复验状态。')
      return result.code===0
    })
    await writeFile(join(channel,'finished'),'done',{flag:'wx',mode:0o600})
    const result=await server
    if (!result || result.code!==0 || result.reason || result.signal || result.truncated ||
        !result.output.split('\n').some(line=>/Tests run: 1, Failures: 0, Errors: 0, Skipped: 0, /.test(line) &&
          line.trim().endsWith(' -- in '+expected)) ||
        !result.output.includes('BUILD SUCCESS')) throw new ServiceProblem(report)
    if (journey && profile.input.feature==='retry') await finishRetry(channel,observation)
    return observation
  } finally {
    controller.abort()
    await server
  }
}

const prefix=(directory:string)=>'yss-live-service-'+sha256(directory).slice(0,24)+'-'

// An unclean shutdown can leave a private copy on disk. The server already
// owns the exclusive data lock at startup. Only remove its own marked runs.
export async function recoverLocalService(directory:string) {
  const parent=await realpath(tmpdir())
  const start=prefix(directory)
  for (const name of await readdir(parent)) {
    if (!name.startsWith(start) || !/^[a-zA-Z0-9]{6}$/.test(name.slice(start.length))) continue
    const root=join(parent,name)
    try {
      const info=await lstat(root)
      if (!info.isDirectory() || info.uid!==process.getuid?.() || info.mode&0o077) continue
      const owner=join(root,'.workbench-run')
      const mark=await lstat(owner)
      if (!mark.isFile() || mark.uid!==info.uid || mark.size!==64 ||
          await readFile(owner,'utf8')!==sha256(directory+'\0'+root)) continue
      await rm(root,{recursive:true,maxRetries:2})
    } catch { /* Never follow an unrecognized or inaccessible directory. */ }
  }
  await cleanServiceDatabases(directory,AbortSignal.timeout(8000))
}

type Job=Omit<Inputs,'profile'>&{profile:Inputs['profile']|NativeService|GeneratedService}
export async function runLocalService(input:Job):Promise<ServiceReading> {
  if (!homeCommandAvailable('required')) throw new ServiceProblem('本机不能隔离服务，已保留复验。')
  const {directory,signal,check,phase}=input
  await check()
  return withServiceCopy(directory,async root=>{
    if (input.profile.kind==='request') return await exerciseGenerated({...input,root,profile:input.profile},
      input.profile.program.target.server==='spring'?await runtimes():undefined)
    const paths=await runtimes(input.profile.kind==='native'?undefined:input.web)
    if (input.profile.kind==='native') {
      const api=join(root,'api')
      await checkout(input.api,api,backend,signal)
      await offlineSettings(api,paths)
      await check()
      phase('database')
      await cleanServiceDatabases(directory,signal)
      const {cases}=input.profile
      return await isolatedDatabase(directory,signal,check,async(database,env)=>{
        const samples:ServiceReading['samples']=[]
        let successful=0,denied=0,passed=true
        for (const [index,test] of cases.entries()) {
          await check()
          phase('server')
          const port=await reserveLoopbackPort()
          const reading=await exerciseNative({api,paths,check,signal,database,env,port},test,()=>phase('interaction'))
          successful+=reading.successful
          denied+=reading.denied
          passed &&= reading.passed
          for (const s of reading.samples.slice(0,Math.floor(12/cases.length)))
            samples.push({...s,action:'用例 '+(index+1)+' · '+s.action})
        }
        return {at:new Date().toISOString(),result:passed?'passed' as const:'failed' as const,samples,
          environment:'本机隔离 Spring Boot 服务 · JUnit',
          observation:'实测 '+cases.length+' 条服务用例，读回 '+successful+' 次业务结果'+
            (denied?'，另有 '+denied+' 次请求被拒绝':'')+(passed?'，用例断言均成立。':'，有断言未通过。')}
      },()=>phase('cleanup'),cases.some(c=>c.postgres))
    }
    const paired={...input,profile:input.profile}
    const dirs=await fixture(root,paired,paths)
    await check()
    phase('database')
    await cleanServiceDatabases(directory,signal)
    return await isolatedDatabase(directory,signal,check,async (database,settings)=>{
      const port=await reserveLoopbackPort()
      return exercise(paired,paths,dirs,port,database,settings)
    },()=>phase('cleanup'),paired.profile.kind==='journey')
  })
}

export async function withServiceCopy<T>(directory:string,run:(root:string)=>Promise<T>) {
  const root=await mkdtemp(join(await realpath(tmpdir()),prefix(directory)))
  try {
    await writeFile(join(root,'.workbench-run'),sha256(directory+'\0'+root),{mode:0o600,flag:'wx'})
    return await run(root)
  } finally { await rm(root,{force:true,recursive:true,maxRetries:2}) }
}
