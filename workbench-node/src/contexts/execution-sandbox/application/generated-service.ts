import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { identifier, programKey, type GeneratedService, type ServiceTarget } from './generated-program.js'
import { productionFile } from './generated-inventory.js'
import { readResponses } from './generated-readback.js'
import { isolateScripts } from './generated-run.js'
import { runHomeCommand } from './home-command.js'
import { checkout, type Source } from './scenario-copy.js'
import { cleanServiceDatabases, isolatedDatabase } from './service-database.js'
import { offlineSettings, startMaven, type RuntimePaths } from './service-maven.js'
import { ServiceProblem, type ServicePhase } from './service-profile.js'
import { reserveLoopbackPort } from './service-readback.js'

type Job={directory:string;root:string;api:Source;signal:AbortSignal;profile:GeneratedService
  check:()=>Promise<void>;phase:(stage:ServicePhase)=>void}
type Spring=Extract<ServiceTarget,{server:'spring'}>
const unavailable='隔离服务未完整运行，工作台会自动重试。'

// Neither launcher receives test expectations or connects to an existing
// deployment. Launch from a disposable production copy on loopback only.
const nodeHost=String.raw`
import { createServer } from 'node:http'
import { writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
const {YSS_PROBE_DIR:dir,YSS_PROBE_PORT:port,YSS_ENTRY:file,YSS_MEMBER:member}=process.env
const mod=await import(pathToFileURL(join(process.cwd(),file)).href)
const app=mod[member]??mod.default?.[member]
if(typeof app!=='function') process.exit(2)
const server=createServer(app)
await new Promise((resolve,reject)=>server.once('error',reject).listen(Number(port),'127.0.0.1',resolve))
if(server.address()?.port!==Number(port))process.exit(2)
writeFileSync(join(dir,'ready'),port,{flag:'wx',mode:0o600})
while(!existsSync(join(dir,'finished')))await delay(75)
server.closeAllConnections()
server.close(()=>process.exit(0))
`

async function springHost(api:string,target:Spring) {
  const {module,application}=target
  const names=application.split('.')
  if (!names.every(identifier) || names.length<2 || module && !/^[a-zA-Z][\w-]{0,100}$/.test(module))
    throw new ServiceProblem(unavailable)
  const dir=join(api,module,'src/test/java',...names.slice(0,-1))
  await mkdir(dir,{recursive:true,mode:0o700})
  const pkg=names.slice(0,-1).join('.')
  // A Boot app with no test dependency can use its own managed JUnit
  // version. Patch only the isolated POM, offline, for this invocation.
  const pom=join(api,module,'pom.xml')
  const text=await readFile(pom,'utf8')
  if (!/spring-boot-starter-test|junit-jupiter/.test(text)) {
    const dependencies=/<dependencies\s*>/.exec(text.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g,
      s=>' '.repeat(s.length)))
    if (!dependencies) throw new ServiceProblem(unavailable)
    const at=dependencies.index+dependencies[0].length
    await writeFile(pom,text.slice(0,at)+'<dependency><groupId>org.junit.jupiter</groupId>'+
      '<artifactId>junit-jupiter</artifactId><scope>test</scope></dependency>'+text.slice(at))
  }
  await writeFile(join(dir,'WorkbenchServiceTest.java'),`package ${pkg};
import java.nio.file.*;
public class WorkbenchServiceTest {
  @org.junit.jupiter.api.Test public void observe() throws Exception {
    String port = System.getenv("YSS_PROBE_PORT");
    Path dir = Path.of(System.getenv("YSS_PROBE_DIR"));
    try (var app = org.springframework.boot.SpringApplication.run(${application}.class,
         "--server.address=127.0.0.1", "--server.port="+port, "--spring.main.register-shutdown-hook=false")) {
      if (!port.equals(app.getEnvironment().getProperty("local.server.port"))) throw new IllegalStateException();
      Files.writeString(dir.resolve("ready"),port,StandardOpenOption.CREATE_NEW);
      while (!Files.exists(dir.resolve("finished"))) Thread.sleep(100);
    }
  }
}`,{flag:'wx',mode:0o600})
  return pkg+'.WorkbenchServiceTest'
}

export async function listening(channel:string,port:number) {
  const file=join(channel,'ready')
  if (await realpath(file).catch(()=>'')!==file) return false
  const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const info=await fd.stat()
    return info.isFile() && info.size===String(port).length && (await fd.readFile('utf8'))===String(port)
  } finally { await fd.close() }
}

export const springInputs=/^(?:(?:[\w.-]+\/)*(?:src\/main\/|pom\.xml$)|mvnw$|\.mvn\/wrapper\/maven-wrapper\.properties$)/

export async function applicationHost(source:Source,api:string,signal:AbortSignal,file:string,
  target:ServiceTarget,paths?:RuntimePaths) {
  if (!source.files.has(file) || !productionFile(file)) throw new ServiceProblem(unavailable)
  let test:string|undefined
  let readOnly:string[]=[]
  if (target.server==='spring') {
    if (!paths) throw new ServiceProblem(unavailable)
    await checkout(source,api,springInputs,signal)
    await offlineSettings(api,paths)
    test=await springHost(api,target)
  } else {
    if (!identifier(target.member)) throw new ServiceProblem(unavailable)
    readOnly=await isolateScripts(source,api,signal)
    await writeFile(join(api,'workbench-service.mjs'),nodeHost,{flag:'wx',mode:0o600})
  }
  function launch(channel:string,port:number,database:number,env:Record<string,string>,abort:AbortSignal,
    check:()=>Promise<void>,interactive=false) {
    return (target.server==='spring'
      ? startMaven({api,paths:paths!,channel,env,port,database,signal:abort,check,interactive},target.module,test+'#observe')
      : runHomeCommand(api,['node','--max-old-space-size=384','workbench-service.mjs'],abort,check,
        {testRunner:true,timeoutMs:interactive?55*60000:90000,serviceFixture:{readOnly,ports:[],server:true,
          env:{YSS_PROBE_DIR:channel,YSS_PROBE_PORT:String(port),YSS_ENTRY:file,YSS_MEMBER:target.member}}}))
  }
  return {launch,test}
}

export async function exerciseGenerated(job:Job,paths?:RuntimePaths) {
  const {directory,signal,check,phase,profile}=job
  const api=join(job.root,'api')
  const {program}=profile
  const {file,target}=program
  if (programKey(program)!==profile.stamp)
    throw new ServiceProblem(unavailable)
  const {launch,test}=await applicationHost(job.api,api,signal,file,target,paths)
  async function run(database:number,env:Record<string,string>) {
    await check()
    phase('server')
    const channel=await mkdtemp(join(api,'probe-'))
    const port=await reserveLoopbackPort()
    const controller=new AbortController()
    const abort=AbortSignal.any([controller.signal,signal])
    let done=false
    const server=launch(channel,port,database,env,abort,check)
      .catch(()=>undefined).finally(()=>{done=true})
    try {
      while (!await listening(channel,port)) {
        if (done) {
          const result=await server
          if (test && result && /offline mode|has not been downloaded|Could not resolve dependencies/i.test(result.output))
            throw new ServiceProblem('本机暂缺服务依赖，工作台会自动重试。')
          if (!test && result && /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(result.output))
            throw new ServiceProblem('服务所需的模块暂不可用，工作台会自动重试。')
          throw new ServiceProblem(unavailable)
        }
        await delay(150,undefined,{signal})
      }
      if (done) throw new ServiceProblem(unavailable)
      await check()
      phase('interaction')
      const reading=await readResponses(program,port,signal,check)
      if (done) throw new ServiceProblem(unavailable)
      await writeFile(join(channel,'finished'),'done',{flag:'wx',mode:0o600})
      const result=await server
      if (!result || result.code!==0 || result.truncated || result.reason || result.signal ||
          test && (!result.output.includes('BUILD SUCCESS') || !result.output.split('\n').some(line=>
            /Tests run: 1, Failures: 0, Errors: 0, Skipped: 0, /.test(line) && line.trim().endsWith(' -- in '+test))))
        throw new ServiceProblem(unavailable)
      return reading
    } finally {
      controller.abort()
      await server
    }
  }
  if (target.server!=='spring' || !target.postgres) return run(0,{})
  phase('database')
  await cleanServiceDatabases(directory,signal)
  return isolatedDatabase(directory,signal,check,run,()=>phase('cleanup'),true)
}
