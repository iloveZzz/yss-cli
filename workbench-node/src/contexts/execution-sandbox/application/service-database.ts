import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { sha256 } from '../../../protocol.js'
import { ServiceProblem } from './service-profile.js'

const run = promisify(execFile)
const env = { PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', HOME:homedir() }
const unavailable = '本机容器服务暂不可用，恢复后工作台会自动重试。'
const label = 'tech.ysstech.workbench.recheck'
const idPattern = /^[0-9a-f]{64}$/

// Docker is only used by this trusted host adapter, never via the project's
// Maven build, a shell, profile arguments, renderer input or remote context.
async function localDocker(signal:AbortSignal) {
  const file = ['/usr/local/bin/docker','/opt/homebrew/bin/docker'].find(p=>existsSync(p))
  if (!file) throw new ServiceProblem(unavailable)
  const invoke = async (argv:string[], extra:Record<string,string>={}, abort:AbortSignal|undefined=signal) => {
    try {
      return (await run(file,argv,{signal:abort,timeout:12000,maxBuffer:32768,env:{...env,...extra}})).stdout.trim()
    } catch { throw new ServiceProblem(unavailable) }
  }
  const socket = await invoke(['context','inspect','--format','{{.Endpoints.docker.Host}}'])
  if (!/^unix:\/\/\/[^\0\r\n]+$/.test(socket)) throw new ServiceProblem('仅允许使用本机容器服务，未连接外部环境。')
  return (args:string[], extra?:Record<string,string>, abort?:AbortSignal) =>
    invoke(['--host',socket,...args],extra,abort)
}

type Docker = Awaited<ReturnType<typeof localDocker>>
const owner = (dir:string) => sha256('yss-service-db/1:'+dir).slice(0,32)
async function owned(docker:Docker, dir:string, signal:AbortSignal) {
  const out = await docker(['ps','--all','--no-trunc','--filter','label='+label+'='+owner(dir),
    '--format','{{.ID}} {{.Names}}'],{},signal)
  return out.split('\n').flatMap(line=>{
    const [id,name]=line.split(' ')
    return idPattern.test(id) && /^yss-recheck-[a-f0-9]{24}$/.test(name) ? [{id,name}] : []
  })
}

// Only one instance holds the data-root lock. Sweep only this installation's
// labelled, randomly named resources after an interrupted previous process.
export async function cleanServiceDatabases(dir:string,signal:AbortSignal) {
  const docker=await localDocker(signal)
  for (const {id} of await owned(docker,dir,signal))
    await docker(['rm','--force','--volumes',id])
}

export async function isolatedDatabase<T>(directory:string, signal:AbortSignal, check:()=>Promise<void>,
  execute:(port:number,settings:Record<string,string>)=>Promise<T>, cleanup:()=>void, persistenceTest=false) {
  const docker=await localDocker(signal)
  const image=await docker(['image','inspect','--format','{{.Id}}','postgres:18-alpine']).catch(()=>'')
  if (!/^sha256:[0-9a-f]{64}$/.test(image)) throw new ServiceProblem('本机暂缺 PostgreSQL 18 镜像，已保留复验。')
  const suffix = randomBytes(12).toString('hex')
  const name='yss-recheck-'+suffix
  const user='yss_recheck'
  const password=randomBytes(24).toString('hex')
  const database=(persistenceTest?'scrm_persistence_test_':'yss_recheck_')+suffix
  await check()
  signal.throwIfAborted()
  let id:string|undefined
  try {
    id=await docker(['run','--detach','--pull=never','--rm','--name',name,'--label',label+'='+owner(directory),
      '--publish','127.0.0.1::5432','--env','POSTGRES_DB','--env','POSTGRES_USER','--env','POSTGRES_PASSWORD',
      '--tmpfs','/var/lib/postgresql:rw,nosuid,size=512m',image],
    {POSTGRES_DB:database,POSTGRES_USER:user,POSTGRES_PASSWORD:password})
    if (!idPattern.test(id)) throw new ServiceProblem(unavailable)
    for (let n=0;n<55;n++) {
      signal.throwIfAborted()
      if (n%5===0) await check()
      const ready=await docker(['exec',id,'pg_isready','--host=127.0.0.1','--username='+user,'--dbname='+database])
        .then(()=>true,()=>false)
      if (ready) {
        const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(await docker(['port',id,'5432/tcp']))?.[1])
        if (!Number.isInteger(port) || port<1024 || port>65535) throw new ServiceProblem(unavailable)
        const jdbc='jdbc:postgresql://127.0.0.1:'+port+'/'+database
        return await execute(port,{YSS_TEST_JDBC_URL:jdbc,YSS_TEST_JDBC_USERNAME:user,YSS_TEST_JDBC_PASSWORD:password})
      }
      await delay(1000,undefined,{signal})
    }
    throw new ServiceProblem('隔离数据库启动超时，工作台会重新准备。')
  } finally {
    // A pause or shutdown may have retired the record. It must never
    // interfere with removing this run's own database and volume.
    try { cleanup() } catch { /* the UI no longer owns this run */ }
    const limit=AbortSignal.timeout(10000)
    const found=id && idPattern.test(id) ? id : (await owned(docker,directory,limit)).find(r=>r.name===name)?.id
    if (found) await docker(['rm','--force','--volumes',found],{},limit)
  }
}
