import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { sha256 } from '../../../protocol.js'
import type { ExperienceStep } from '../../../protocol/experience.js'
import { prepareExperienceData } from './experience-data.js'
import { hostExperience, type ExperienceApi } from './experience-host.js'
import type { ExperiencePlan, StaffBackend } from './experience-plan.js'
import { buildExperienceWeb, pageInput } from './experience-web.js'
import { scriptInput } from './generated-run.js'
import { applicationHost, listening, springInputs } from './generated-service.js'
import { homeCommandAvailable } from './home-command.js'
import { journeyServer } from './journey-fixture.js'
import { backend, checkout, type Source } from './scenario-copy.js'
import { isolatedDatabase } from './service-database.js'
import { offlineSettings, startMaven, type RuntimePaths } from './service-maven.js'
import { ServiceProblem } from './service-profile.js'
import { reserveLoopbackPort } from './service-readback.js'
import { recoverLocalService, runtimes, withServiceCopy } from './service-runner.js'

type Job={
  directory:string;web:Source;api?:Source;plan:ExperiencePlan;signal:AbortSignal
  check:()=>Promise<void>;validate:(capturing?:boolean)=>Promise<void>;phase:(stage:ExperienceStep)=>void
  beforeOpen?:(rebuild:(web:Source)=>Promise<()=>void>)=>Promise<void>
  ready:(credentials:{origin:string;grant:string})=>void
}
type Launch=Awaited<ReturnType<typeof applicationHost>>['launch']
const unavailable='体验服务未能正常运行，已保留验收进度。请重新开始体验。'
// A different owner label from background verification. Neither cleanup
// path can affect an active run of the other kind.
const owner=(directory:string)=>directory+'\0interactive'
export const recoverExperience=(directory:string)=>recoverLocalService(owner(directory))

function staffInput(settings:StaffBackend,file:string) {
  return backend.test(file) && (file===settings.fixture.file ||
    !/(?:^|\/)src\/test\/java\/.*(?:Test|Tests|IT)\.java$/.test(file))
}

// Always share file selection with the actual copies. A test edit can
// invalidate a technical result without changing the screen being used.
export function experienceInputs(plan:ExperiencePlan) {
  const {web,api}=plan
  return {
    page:(file:string)=>pageInput(web,file),
    server:(file:string)=>!!api && (api.kind==='staff'?staffInput(api,file):
      api.target.server==='spring'?springInputs.test(file):scriptInput(file)),
  }
}

async function staffHost(input:Source,api:string,settings:StaffBackend,signal:AbortSignal,
  paths:RuntimePaths):Promise<Launch> {
  const {fixture,data}=settings
  // Keep the real service and shared test helpers. Unrelated test classes
  // do not have to compile for an interactive server to start.
  const files=new Set([...input.files].filter(f=>staffInput(settings,f)))
  await checkout({root:input.root,files},api,/./,signal)
  await offlineSettings(api,paths)
  if (!input.files.has(fixture.file)) throw new ServiceProblem(unavailable)
  const file=join(api,fixture.file)
  const source=await readFile(file,'utf8')
  if (sha256(source)!==fixture.digest) throw new ServiceProblem('数据准备方式已更新，请重新开始体验。')
  await writeFile(file,journeyServer(source,data,true),{mode:0o600})
  return (channel,port,database,env,abort,check)=>startMaven(
    {api,paths,channel,env,port,database,signal:abort,check,interactive:true},
    fixture.module,fixture.className+'#yssObserveJourney')
}

async function run(job:Job,root:string) {
  const {plan,signal,phase,check}=job
  phase('building')
  let build=0
  const compile=(source:Source)=>buildExperienceWeb(source,join(root,'page-'+build++),plan.web,job)
  let files=await compile(job.web)
  await check()
  async function serve(api?:ExperienceApi,alive=()=>true) {
    phase('seeding')
    if (api && plan.api) await prepareExperienceData(api,plan.api,signal,check)
    if (job.beforeOpen) {
      // Keep the last coherent copy until both ends of a rebuild match.
      await job.beforeOpen(async source=>{
        phase('building')
        const next=await compile(source)
        return ()=>{files=next}
      })
    } else await job.validate()
    signal.throwIfAborted()
    if (!alive()) throw new ServiceProblem(unavailable)
    const site=await hostExperience(files,plan.web.page,api,signal,alive)
    try {
      job.ready({origin:site.origin,grant:site.grant})
      while (!signal.aborted) {
        if (!alive()) throw new ServiceProblem(unavailable)
        if (!api) await check()
        await delay(1000,undefined,{signal})
      }
    } finally { site.close() }
  }
  const target=plan.api
  if (!target) { await job.validate(true); return serve() }
  if (!job.api) throw new ServiceProblem(unavailable)
  const api=join(root,'api')
  const staff=target.kind==='staff'
  const paths=staff || target.target.server==='spring'?await runtimes():undefined
  const launch=staff ? await staffHost(job.api,api,target,signal,paths!) :
    (await applicationHost(job.api,api,signal,target.file,target.target,paths)).launch
  // Freeze a coherent copy before launching the long-running database and
  // server. No files in a live instance are ever patched in place.
  await job.validate(true)
  async function start(database:number,env:Record<string,string>) {
    await check()
    phase('server')
    const channel=await mkdtemp(join(api,'probe-'))
    const port=await reserveLoopbackPort()
    const control=new AbortController()
    let done=false
    const server=launch(channel,port,database,env,AbortSignal.any([control.signal,signal]),check,true)
      .catch(()=>undefined).finally(()=>{done=true})
    try {
      while (!await listening(channel,port)) {
        if (done) {
          const result=await server
          if (result && /offline mode|has not been downloaded|Could not resolve dependencies|MODULE_NOT_FOUND/i.test(result.output))
            throw new ServiceProblem('当前工程所需的服务依赖尚未在本机就绪。')
          throw new ServiceProblem(unavailable)
        }
        await delay(250,undefined,{signal})
      }
      await serve(target!.kind==='staff'?{port,channel,loseReply:target!.data.feature==='retry'}:
        {port,routes:target!.routes},()=>!done)
    } finally {
      control.abort()
      await server
    }
  }
  if (!staff && (target.target.server!=='spring' || !target.target.postgres)) return start(0,{})
  phase('database')
  return isolatedDatabase(owner(job.directory),signal,check,start,()=>phase('stopping'),true)
}

export async function runExperience(job:Job) {
  if (!homeCommandAvailable('required')) throw new ServiceProblem('当前系统无法隔离运行本机体验。')
  await job.check()
  await withServiceCopy(owner(job.directory),root=>run(job,root))
}
