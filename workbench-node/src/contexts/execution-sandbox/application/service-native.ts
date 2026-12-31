import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import type { ServiceReading } from '../../../protocol/board-progress.js'
import { sha256 } from '../../../protocol.js'
import { javaTestSource } from './home-assertions.js'
import { type ServiceCase } from './scenario-service.js'
import { startMaven, type FixtureSetup } from './service-maven.js'
import { ServiceProblem } from './service-profile.js'

const incomplete='服务用例没有产生完整的业务读回，暂不能确认。'
const changed='服务用例入口与本轮计划不一致，正在重新核对。'

export function isolatedServer(source:string) {
  const code=javaTestSource(source).code
  const match=/@SpringBootTest\s*\([^)]*?\b(RANDOM_PORT)\b/.exec(code)
  if (!match) throw new ServiceProblem(changed)
  const offset=match.index+match[0].length-match[1].length
  // This is a public key generated for a disposable test issuer. Keep the
  // sandbox's blanket denial of private key file extensions intact.
  return (source.slice(0,offset)+'DEFINED_PORT'+source.slice(offset+match[1].length))
    .replace(/(Files\.createTempFile\("[\w-]+"\s*,\s*)"\.pem"/g,'$1".pub"')
}

function instrument(source:string,listen:number) {
  const input=isolatedServer(source)
  const code=javaTestSource(input).code
  const ports=[...input.matchAll(/@(?:Value\(\s*"\$\{local\.server\.port\}"\s*\)|LocalServerPort)\s+(?=(?:private\s+|protected\s+|public\s+)?(?:int|Integer)\s+\w+\s*;)/g)]
    .filter(m=>code[m.index]==='@')
  if (ports.length!==1) throw new ServiceProblem(changed)
  const start=ports[0].index
  return input.slice(0,start)+'@org.springframework.beans.factory.annotation.Value("'+listen+'")\n    '+
    input.slice(start+ports[0][0].length)
}

async function contents(message:IncomingMessage) {
  const chunks:Buffer[]=[]
  let size=0
  for await (const chunk of message) {
    if ((size+=chunk.length)>2*1024*1024) throw new ServiceProblem(incomplete)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// Measure real exchanges independently of Maven. The disposable server and
// its test client can only reach the isolated DB and this loopback listener.
// Project the response shape and business counts, never a body, URL or ID.
function business(content:Buffer) {
  const json=JSON.parse(content.toString('utf8'))
  if (json===null || typeof json!=='object' || json.success===false) return
  const payload=Object.hasOwn(json,'data')?json.data:json
  const total=Number.isSafeInteger(json.totalCount) && json.totalCount>=0?json.totalCount:undefined
  if (Array.isArray(payload)) return {条数:payload.length,总数:total}
  if (payload && typeof payload==='object' && Object.keys(payload).length) return {业务字段数:Object.keys(payload).length}
  if (typeof payload==='boolean') return {结果:payload}
}

export async function exerciseNative(setup:Omit<FixtureSetup,'channel'>,test:ServiceCase,interacting:()=>void) {
  const {api,port,signal}=setup
  const file=join(api,test.file)
  const original=await readFile(file,'utf8')
  if (sha256(original)!==test.digest) throw new ServiceProblem(changed)
  const channel=await mkdtemp(join(api,'probe-'))
  const pending=new Set<Promise<void>>()
  let attempts=0,denied=0,broken=false,successful=0
  const samples:ServiceReading['samples']=[]
  async function observe(req:IncomingMessage,res:ServerResponse) {
    try {
      const path=req.url??'',method=req.method??''
      if (++attempts>96 || !/^(?:POST|GET|PUT|PATCH|DELETE)$/.test(method) ||
          !/^\/api\/[\w./-]+(?:\?[^#\s]*)?$/.test(path) || path.includes('//') || path.includes('..')) {
        broken=true
        res.writeHead(403).end()
        return
      }
      if (attempts===1) interacting()
      const data=await contents(req)
      const response=await new Promise<IncomingMessage>((resolve,reject)=>{
        const headers:Record<string,string>={'content-length':String(data.length),'accept':'application/json'}
        for (const k of ['content-type','authorization','idempotency-key','if-match']) {
          const v=req.headers[k]
          if (typeof v==='string') headers[k]=v
        }
        const upstream=request({host:'127.0.0.1',port,path,method,agent:false,headers,
          signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])},resolve)
        upstream.once('error',reject).end(data)
      })
      const status=response.statusCode??502,content=await contents(response)
      if (status>=200 && status<300) {
        const observed=business(content)
        if (observed) {
          successful++
          if (samples.length<12) samples.push({status,action:'请求 '+attempts+' · '+method,readback:JSON.stringify(observed)})
        }
      } else if (status>=400 && status<500) denied++
      else broken=true
      res.writeHead(status,{'content-type':'application/json'}).end(content)
    } catch {
      broken=true
      if (!res.headersSent && !res.destroyed) res.writeHead(502).end()
    }
  }
  const server=createServer((req,res)=>{
    const work=observe(req,res)
    pending.add(work)
    void work.then(()=>pending.delete(work),()=>{broken=true;pending.delete(work)})
  })
  await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  try {
    const client=(server.address() as AddressInfo).port
    await writeFile(file,instrument(original,client),{mode:0o600})
    const run=await startMaven({...setup,channel},test.module,test.className+'#'+test.method,client)
    await Promise.allSettled([...pending])
    signal.throwIfAborted()
    const match=[...run.output.matchAll(/Tests run: 1, Failures: ([01]), Errors: 0, Skipped: 0, .* -- in ([\w.]+)\s*$/gm)]
      .find(m=>m[2]===test.className)
    if (broken || !samples.length || run.truncated || run.reason || run.signal || !match ||
        !(run.code===0 && match[1]==='0' && run.output.includes('BUILD SUCCESS') ||
          run.code===1 && match[1]==='1' && run.output.includes('BUILD FAILURE')))
      throw new ServiceProblem(incomplete)
    return {passed:run.code===0,samples,successful,denied}
  } finally {
    const closing=new Promise<void>(r=>server.close(()=>r()))
    server.closeAllConnections()
    await closing
    await Promise.allSettled([...pending])
    await writeFile(file,original,{mode:0o600})
  }
}
