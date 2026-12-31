import { request, type IncomingMessage } from 'node:http'
import type { ServiceReading } from '../../../protocol/board-progress.js'
import { fieldName, matches, readField, validData, type HttpProgram } from './generated-program.js'
import { requestPath } from './generated-request.js'
import { ServiceProblem } from './service-profile.js'

type Sample=HttpProgram['examples'][number]
const incomplete='本机接口没有返回可核对的结果，工作台会自动重试。'

// Only the Workbench host receives expected values. No inherited headers,
// proxy, redirects, alternate host, retry of POST, or executable input.
async function send(sample:Sample,port:number,signal:AbortSignal) {
  if (!requestPath(sample.path) || !['GET','POST'].includes(sample.method) ||
      (sample.method==='POST' ? !validData(sample.body) : sample.body!==undefined)) throw new ServiceProblem(incomplete)
  const data=sample.body===undefined?undefined:Buffer.from(JSON.stringify(sample.body))
  const response=await new Promise<IncomingMessage>((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,method:sample.method,path:encodeURI(sample.path),
      agent:false,signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),
      headers:{accept:'application/json, text/plain',...data?{'content-type':'application/json','content-length':data.length}:{}}},
    resolve)
    req.once('error',reject)
    req.end(data)
  })
  const status=response.statusCode
  const chunks:Buffer[]=[]
  let size=0
  for await (const chunk of response) {
    if ((size+=chunk.length)>256*1024) throw new ServiceProblem(incomplete)
    chunks.push(chunk)
  }
  if (!status || !response.complete) throw new ServiceProblem(incomplete)
  const mime=response.headers['content-type']?.split(';')[0].trim().toLowerCase()
  const raw=new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks))
  const value:unknown=raw && (mime==='application/json' || mime?.endsWith('+json')) ? JSON.parse(raw) :
    mime==='text/plain' && raw ? raw : undefined
  return {status,value}
}

export async function readResponses(program:HttpProgram,port:number,signal:AbortSignal,check:()=>Promise<void>):Promise<ServiceReading> {
  const samples:ServiceReading['samples']=[]
  let failures=0,total=0
  for (const [i,row] of program.examples.entries()) {
    await check()
    signal.throwIfAborted()
    if (!row.checks.length) throw new ServiceProblem(incomplete)
    const {status,value}=await send(row,port,signal)
    const success=status>=200 && status<300 && (!row.status || status===row.status)
    const readings=row.checks.map(c=>{
      const field=readField(value,c)
      const match=matches(value,c)
      if (!match) failures++
      total++
      // Never copy arbitrary returned strings, objects or identifiers.
      const actual=match && (typeof field==='number' || typeof field==='boolean') ? String(field) :
        match?'相符':field===undefined?'未读到':'不符'
      return (fieldName(c.field)??'返回值')+' '+actual
    })
    if (!success) failures++
    samples.push({action:'第 '+(i+1)+' 组 · '+row.method+' 请求',status,
      readback:'响应状态 '+status+(success?'':' 不符合要求')+'，'+readings.join('，')+'。'})
  }
  if (!samples.length) throw new ServiceProblem(incomplete)
  return {at:new Date().toISOString(),result:failures?'failed':'passed',samples,
    environment:program.target.server==='spring'?'本机隔离 Spring Boot 服务':'本机隔离 Node.js 服务',
    observation:'实测 '+samples.length+' 次接口请求，核对响应状态和 '+total+' 项业务结果，'+
      (failures?failures+' 项不符。':'全部相符。')}
}
