import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { type AddressInfo } from 'node:net'
import { randomBytes } from 'node:crypto'
import type { ServiceReading } from '../../../protocol/board-progress.js'
import type { Observations } from './journey-reading.js'
import { ServiceProblem, type ServiceProfile } from './service-profile.js'

type Step=ServiceProfile['samples'][number]
type Fields=Step['query']
const incomplete='真实接口没有返回完整的业务数据，已保留本次复验。'

async function body(message:IncomingMessage) {
  const chunks:Buffer[]=[]
  let size=0
  for await (const chunk of message) {
    if ((size+=chunk.length)>1024*1024) throw new ServiceProblem(incomplete)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function field(source:unknown,key:string):unknown {
  if (!source || typeof source!=='object' || !Object.hasOwn(source,key)) return
  return (source as Record<string,unknown>)[key]
}

// Retain only expected test values or a mismatch marker. Never copy raw HTTP
// bodies, arbitrary fields, browser headers or authentication into a receipt.
function project(source:unknown,expected:Fields) {
  const output:Record<string,unknown>=Object.create(null)
  let match=true
  for (const [path,wanted] of Object.entries(expected)) {
    const [key,row]=path.split('.*.')
    let actual=field(source,key)
    if (row) actual=Array.isArray(actual)?actual.map(item=>field(item,row)):undefined
    const sorted=(value:unknown)=>JSON.stringify(Array.isArray(value)?value.slice().sort():value)
    if (sorted(actual)===sorted(wanted)) output[path]=actual
    else { output[path]='与测试样本不符'; match=false }
  }
  return {match,output}
}

// The sentence shown to the person doing the walkthrough comes from the
// same whitelisted fields as the receipt. Never interpolate a raw response.
function describe(template:string, samples:ServiceReading['samples']) {
  const result=template.replace(/\{(\d+)\.(query|response)\.([\w.*]+)\}/g, (_match,ordinal,part,key)=>{
    const sample=samples[Number(ordinal)-1]
    const actual=sample && field(field(JSON.parse(sample.readback),part),key)
    if (actual===undefined) throw new ServiceProblem(incomplete)
    return Array.isArray(actual) ? actual.join('、') : String(actual)
  })
  if (/[{}]/.test(result) || result.length>480) throw new ServiceProblem(incomplete)
  return result
}

export async function reserveLoopbackPort() {
  const server=createServer()
  await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const port=(server.address() as AddressInfo).port
  await new Promise<void>(resolve=>server.close(()=>resolve()))
  return port
}

// The Vue interaction cannot return a verdict. The host observes the actual
// HTTP exchange with the fresh service and checks each step independently.
export async function captureService(profile:Observations,port:number,signal:AbortSignal,
  interact:(port:number,nonce:string)=>Promise<boolean>):Promise<ServiceReading> {
  const nonce=randomBytes(24).toString('hex')
  const samples:ServiceReading['samples']=[]
  let count=0, broken=false, different=false
  let paths=[profile,...profile.alternatives??[]]
  const pending=new Set<Promise<void>>()
  async function receive(req:IncomingMessage,res:ServerResponse) {
    let required=false
    try {
      const path=req.url ?? ''
      const tracked=profile.retry?profile.retry.required(path):path===profile.endpoint
      if (req.headers['x-yss-probe']!==nonce || !/^\/api\/[\w/-]+(?:\?[^#\s]*)?$/.test(path) ||
          path.includes('//') || req.method!==(tracked?'POST':'GET')) {
        res.writeHead(403).end()
        return
      }
      required=tracked
      const data=await body(req)
      const query=path===profile.endpoint ? JSON.parse(data.toString('utf8')) : undefined
      // Sidebar totals can share a list endpoint. Only a fully specified
      // auxiliary query may be excluded, never a partial or extra keyword.
      const auxiliary=query && profile.auxiliary.some(row=>Object.keys(row).length===Object.keys(query).length && project(query,row).match)
      const index=path===profile.endpoint && !auxiliary ? count++ : -1
      required=profile.retry?tracked:index>=0
      // Narrow by the exact request envelope in issue order, before
      // responses can race. Never select a path based on returned data.
      if (index>=0 && paths.length>1) {
        const matching=paths.filter(path=>{
          const step=path.samples[index]
          return step && Object.keys(query).length===Object.keys(step.query).length && project(query,step.query).match
        })
        if (matching.length) paths=matching
        else different=true
      }
      const step=paths[0].samples[index]
      const response=await new Promise<IncomingMessage>((resolve,reject)=>{
        const upstream=request({host:'127.0.0.1',port,method:req.method,path,agent:false,
          signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),headers:{
            'content-type':'application/json','content-length':data.length,accept:'application/json',
            ...(profile.retry && typeof req.headers['idempotency-key']==='string'?{'idempotency-key':req.headers['idempotency-key']}:{}),
            ...(req.headers.authorization ? {authorization:req.headers.authorization} : {}),
          }},resolve)
        upstream.once('error',reject).end(data)
      })
      const status=response.statusCode ?? 502
      const content=await body(response)
      if (profile.retry && tracked) {
        if (profile.retry.observe(path,status,req.headers['idempotency-key'],data,content,samples)) {
          res.destroy()
          return
        }
      } else if (index>=0) {
        if (!step) different=true
        else {
          const input=project(query,step.query)
          const output=project(JSON.parse(content.toString('utf8')),step.response)
          const readback=JSON.stringify({query:input.output,response:output.output})
          if (readback.length>600) throw new ServiceProblem(incomplete)
          samples[index]={action:step.action,status,readback}
          const keys=new Set(Object.keys(step.query).map(key=>key.split('.*.')[0]))
          if (!input.match || !output.match || Object.keys(query).length!==keys.size ||
              (Array.isArray(query.conditions) && query.conditions.some((value:object)=>Object.keys(value).length!==2)) ||
              status<200 || status>=300) different=true
        }
      }
      res.writeHead(status,{'content-type':'application/json'}).end(content)
    } catch {
      // Unmounting a Vue view can cancel an unrelated sidebar GET. A
      // missing required step still fails the count and coverage checks.
      if (required) broken=true
      if (!res.destroyed && !res.headersSent) res.writeHead(502).end()
    }
  }
  const server=createServer((req,res)=>{
    const result=receive(req,res)
    pending.add(result)
    void result.then(()=>pending.delete(result),()=>{broken=true;pending.delete(result)})
  })
  await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  const close=async()=>{
    const closed=new Promise<void>(resolve=>server.close(()=>resolve()))
    server.closeAllConnections()
    await closed
    await Promise.allSettled([...pending])
  }
  let stopped=false
  try {
    const completed=await interact((server.address() as AddressInfo).port,nonce)
    // No outstanding request may change a verdict after it has been saved.
    await close()
    stopped=true
    signal.throwIfAborted()
    if (broken || !samples[0] || Array.from(samples).some(sample=>!sample))
      throw new ServiceProblem(incomplete)
    if (profile.retry) different=profile.retry.failed
    else if (!different && (count!==paths[0].samples.length || samples.length!==count))
      throw new ServiceProblem(incomplete)
    const passed=completed && !different
    return {
      at:new Date().toISOString(),environment:'本机独立 Vue 组件、Spring Boot 与 PostgreSQL 18 测试库',
      result:passed?'passed':'failed',samples,
      observation:passed?describe(paths[0].summary,samples):different?'真实接口的查询或返回值与约定不符。':'服务已响应，页面交互结果与约定不符。',
    }
  } finally {
    if (!stopped) await close()
  }
}
